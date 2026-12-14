using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using MediaLibrary.Core;

namespace MediaLibrary.Native;

internal static class Program
{
    private const int MaximumRequestBytes = 8 * 1024 * 1024;
    private static readonly SemaphoreSlim OutputGate = new(1, 1);
    private static readonly SemaphoreSlim ServiceGate = new(1, 1);
    private static readonly HashSet<string> Commands = new(StringComparer.Ordinal)
    {
        "state", "settings.save", "catalog.query", "catalog.home", "albums.cards", "events.targets", "catalog.events", "catalog.scan", "catalog.errors",
        "asset.edit", "asset.link", "asset.detach", "albums.list", "albums.save", "albums.delete",
        "plan.create", "plans.list", "plan.get", "plan.items", "plan.selectRange", "plan.prepare", "plan.save",
        "plan.split", "plan.keepDuplicate", "plan.detach", "plan.move", "plan.date", "plan.execute", "plan.undo",
        "trash.restore", "trash.purge", "jobs.cancel", "jobs.list", "media.compatible"
    };

    private static async Task Write(object message)
    {
        await OutputGate.WaitAsync();
        try { await Console.Out.WriteLineAsync(Json.Write(message)); await Console.Out.FlushAsync(); }
        finally { OutputGate.Release(); }
    }

    private static string? Argument(string[] args, string name)
    {
        var index = Array.IndexOf(args, name);
        return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
    }

    private static async Task<int> Main(string[] args)
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        var data = Argument(args, "--data-dir");
        var instance = Argument(args, "--instance") ?? "MediaLibrary";
        if (string.IsNullOrWhiteSpace(instance) || instance.Length > 180 || instance.Any(character => !char.IsAsciiLetterOrDigit(character) && character is not '.' and not '-' and not '_'))
            throw new InvalidOperationException("实例标识无效。");
        if (args.Contains("--request-exit"))
        {
            try { using var request = EventWaitHandle.OpenExisting("Local\\" + instance + ".Exit"); request.Set(); }
            catch (WaitHandleCannotBeOpenedException) { }
            return 0;
        }
        if (string.IsNullOrWhiteSpace(data) || !Path.IsPathFullyQualified(data)) throw new InvalidOperationException("需要明确的本机资料目录。");
        var qa = args.Contains("--qa");
        var library = Argument(args, "--library");
        if (qa && (instance == "MediaLibrary" || string.IsNullOrWhiteSpace(library) || !Path.IsPathFullyQualified(library)))
            throw new InvalidOperationException("验收需要独立实例、资料目录和生成的图库。");
        if (qa)
        {
            var sandbox = Path.GetDirectoryName(Paths.Canonical(data));
            var source = Argument(args, "--source");
            if (sandbox == null || Path.GetPathRoot(sandbox) == sandbox ||
                !string.Equals(sandbox, Path.GetDirectoryName(Paths.Canonical(library!)), StringComparison.OrdinalIgnoreCase) ||
                string.Equals(Paths.Canonical(data),Paths.Canonical(library!),StringComparison.OrdinalIgnoreCase) ||
                (source != null && !Paths.IsInside(sandbox,source)))
                throw new InvalidOperationException("验收图库与资料目录必须是同一隔离目录下的独立文件夹。");
            Paths.RejectLinks(Path.GetPathRoot(sandbox)!, data);
            Paths.RejectLinks(Path.GetPathRoot(sandbox)!, library!);
        }
        if (Mutex.TryOpenExisting("Local\\" + instance + ".Installing", out var installing))
        {
            installing.Dispose();
            await Write(new { @event = "startup-error", data = "MediaLibrary 正在安装或升级，请完成后再打开。" });
            return 2;
        }
        using var running = new Mutex(false, "Local\\" + instance + ".Running", out var first);
        if (!first)
        {
            try { using var activateExisting = EventWaitHandle.OpenExisting("Local\\" + instance + ".Activate"); activateExisting.Set(); }
            catch (WaitHandleCannotBeOpenedException) { }
            await Write(new { @event = "existing-instance" });
            return 3;
        }

        var resources = new ConcurrentDictionary<string, Task>();
        using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\" + instance + ".Activate");
        using var exit = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\" + instance + ".Exit");
        var activateWait = ThreadPool.RegisterWaitForSingleObject(activate, (_, _) => _ = Write(new { @event = "host-activate" }), null, -1, false);
        var exitWait = ThreadPool.RegisterWaitForSingleObject(exit, (_, _) => _ = Write(new { @event = "host-exit-request" }), null, -1, false);
        ApplicationService? service = null;
        try
        {
            var tools = Argument(args, "--tools") ?? Path.Combine(AppContext.BaseDirectory, "tools");
            service = new ApplicationService(data, library, Path.Combine(tools, "exiftool", "exiftool.exe"), Path.Combine(tools, "ffmpeg.exe"), args.Contains("--read-only"));
            if (Argument(args, "--source") is string source) service.ApproveSource(source);
            service.Notification += notification => _ = Write(new { @event = "notification", data = notification });
            await Write(new { @event = "ready", data = service.State() });
            while (await Console.In.ReadLineAsync() is string line)
            {
                string id = "";
                try
                {
                    if (Encoding.UTF8.GetByteCount(line) > MaximumRequestBytes) throw new InvalidOperationException("请求过大。");
                    using var message = JsonDocument.Parse(line);
                    var root = message.RootElement;
                    id = root.GetProperty("id").GetString() ?? "";
                    if (id.Length is 0 or > 100) throw new InvalidOperationException("请求标识无效。");
                    var method = root.GetProperty("method").GetString() ?? "";
                    var parameters = root.GetProperty("params").Clone();
                    if (parameters.ValueKind != JsonValueKind.Object) throw new InvalidOperationException("参数格式无效。");
                    if (method == "shutdown")
                    {
                        await service.Shutdown();
                        await Task.WhenAll(resources.Values);
                        await Write(new { id, result = true });
                        break;
                    }
                    if (method == "resource.resolve")
                    {
                        if (resources.Count >= 128) throw new InvalidOperationException("预览请求过多，请稍后重试。");
                        var requestId = id;
                        var task = ResolveResource(service, requestId, parameters);
                        resources[requestId] = task;
                        _ = task.ContinueWith(_ => resources.TryRemove(requestId, out var ignored), TaskScheduler.Default);
                        continue;
                    }
                    await ServiceGate.WaitAsync();
                    try
                    {
                        object? result;
                        if (Commands.Contains(method)) result = service.Call(method, parameters);
                        else if (method == "source.approve") { service.ApproveSource(Required(parameters, "path")); result = true; }
                        else if (method == "backup.export") { service.ExportBackup(Required(parameters, "path")); result = true; }
                        else if (method == "backup.restore") { service.RestoreBackup(Required(parameters, "path")); result = true; }
                        else if (method == "file.resolve")
                        {
                            var file = MediaResources.Find(service, Required(parameters, "id"));
                            result = new { file.Path, Kind = MetadataScanner.Kind(file.Extension), file.Extension };
                        }
                        else throw new InvalidOperationException("不支持的操作。");
                        await Write(new { id, result });
                    }
                    finally { ServiceGate.Release(); }
                }
                catch (Exception error) { await Write(new { id, error = error.Message }); }
            }
            await service.Shutdown();
            await Task.WhenAll(resources.Values);
            return 0;
        }
        catch (Exception error)
        {
            await Write(new { @event = "startup-error", data = error.Message });
            return 1;
        }
        finally
        {
            activateWait.Unregister(null);
            exitWait.Unregister(null);
            if (service != null) { await service.Shutdown(); service.Dispose(); }
        }
    }

    private static string Required(JsonElement parameters, string key)
    {
        var value = parameters.GetProperty(key).GetString();
        if (string.IsNullOrWhiteSpace(value) || value.Length > 32760 || value.Contains('\0')) throw new InvalidOperationException("参数不完整。");
        return value;
    }

    private static async Task ResolveResource(ApplicationService service, string id, JsonElement parameters)
    {
        try
        {
            var kind = Required(parameters, "kind");
            MediaFile file;
            Task<string>? preview = null;
            string? video = null;
            await ServiceGate.WaitAsync();
            try
            {
                file = MediaResources.Find(service, Required(parameters, "id"));
                if (kind is "thumb" or "preview") preview = service.Preview(file, kind == "preview");
                else if (kind == "video" && file.Kind == "video")
                {
                    var proxy = parameters.TryGetProperty("proxy", out var flag) && flag.GetBoolean();
                    video = proxy ? service.VideoProxy(file.Id) ?? throw new IOException("兼容预览尚未生成。") : file.Path;
                    if (proxy) Paths.RequireInside(Path.Combine(service.DataRoot, "Cache"), video);
                }
                else throw new InvalidOperationException("不支持的媒体请求。");
            }
            finally { ServiceGate.Release(); }
            var path = preview != null ? await preview : video!;
            MediaResources.RequireUnchanged(file);
            if (preview != null) Paths.RequireInside(Path.Combine(service.DataRoot, "Cache"), path);
            var mime = preview != null ? "image/jpeg" : MediaResources.VideoMime(Path.GetExtension(path).ToLowerInvariant());
            await Write(new { id, result = MediaResources.Describe(path, mime, file, kind) });
        }
        catch (Exception error) { await Write(new { id, error = error.Message }); }
    }
}
