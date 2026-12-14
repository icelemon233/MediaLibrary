using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using MediaLibrary.Core;
using Microsoft.Data.Sqlite;

namespace MediaLibrary.Core;

public sealed class ApplicationService : IDisposable
{
    public Settings Settings { get; private set; }
    public Catalog? Catalog { get; private set; }
    public bool ReadOnly { get; }
    public string DataRoot { get; }
    public JobState? Job { get; private set; }
    public event Action<object>? Notification;
    private readonly string settingsPath;
    private readonly string exifTool;
    private readonly MetadataScanner scanner;
    private readonly MediaService media;
    private OperationEngine? operations;
    private CancellationTokenSource? cancellation;
    private Task? task;
    private readonly object jobGate = new();
    private readonly HashSet<string> sources = new(StringComparer.OrdinalIgnoreCase);
    private ConcurrentDictionary<string, MediaFile> fileIndex = new();
    private readonly Dictionary<string, string> videoProxies = new();
    public bool Busy => task is { IsCompleted: false };

    public ApplicationService(string dataRoot, string? library, string exif, string ffmpeg, bool readOnly)
    {
        DataRoot = dataRoot; Directory.CreateDirectory(DataRoot); settingsPath = Path.Combine(DataRoot, "settings.json"); ReadOnly = readOnly; exifTool = exif;
        Settings = File.Exists(settingsPath) ? Json.Read<Settings>(File.ReadAllText(settingsPath)) : new Settings();
        if (library != null) Settings.Library = Paths.Canonical(library);
        scanner = new MetadataScanner(exif); media = new(exif, ffmpeg, Path.Combine(DataRoot, "Cache"));
        OpenCatalog();
    }
    private Catalog Db => Catalog ?? throw new InvalidOperationException("请在设置中选择可用的图库文件夹。");
    private void OpenCatalog()
    {
        Catalog?.Dispose(); Catalog = null;
        if (!Directory.Exists(Settings.Library)) return;
        Catalog = new Catalog(Settings.Library, ReadOnly ? Path.Combine(DataRoot, "ReadOnlyIndex") : null); operations = new(Catalog);
        foreach (var plan in Catalog.All<OrganizePlan>("plan")) if (plan.Status == "running") { plan.Status = "interrupted"; Catalog.Put("plan", plan.Id, plan); }
        RefreshFiles();
    }
    public void ApproveSource(string path) { lock (sources) sources.Add(Paths.Canonical(path)); }
    private void RequireIdle() { if (Busy) throw new InvalidOperationException("请等待当前任务完成，或先暂停任务。"); }
    private void RequireWrite() { if (ReadOnly) throw new InvalidOperationException("当前为只读验收模式，不能修改图库文件。"); }
    public object State() => new
    {
        settings = Settings,
        version = System.Reflection.Assembly.GetEntryAssembly()?.GetName().Version?.ToString(3) ?? "0.0.0",
        readOnly = ReadOnly,
        available = Catalog != null,
        count = Catalog?.Count ?? 0,
        job = Job,
        metadataAvailable = File.Exists(exifTool)
    };
    public void SaveSettings(Settings settings)
    {
        if (settings.Theme is not ("system" or "light" or "dark")) throw new InvalidOperationException("不支持的主题。");
        if (ReadOnly && !settings.Library.Equals(Settings.Library, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("只读验收模式不能切换图库。");
        if (string.IsNullOrWhiteSpace(settings.Library) && !string.IsNullOrWhiteSpace(Settings.Library))
            throw new InvalidOperationException("请选择有效的图库文件夹。");
        var chosen = string.IsNullOrWhiteSpace(settings.Library) ? "" : Paths.Canonical(settings.Library);
        var current = string.IsNullOrWhiteSpace(Settings.Library) ? "" : Paths.Canonical(Settings.Library);
        var changed = !chosen.Equals(current, StringComparison.OrdinalIgnoreCase) || (chosen.Length != 0 && Catalog == null && Directory.Exists(chosen));
        settings = settings with { Library = chosen };
        if (changed) { RequireIdle(); Paths.ValidateLibrary(settings.Library); lock (sources) if (!sources.Contains(Paths.Canonical(settings.Library))) throw new InvalidOperationException("请使用文件夹选择器设置图库位置。"); }
        if (changed && !Directory.Exists(settings.Library)) throw new DirectoryNotFoundException("图库目录不存在。");
        Catalog? candidate = null;
        try
        {
            if (changed) { candidate = new Catalog(settings.Library); _ = candidate.Files(); }
            var temp = settingsPath + ".tmp"; File.WriteAllText(temp, Json.Write(settings)); File.Move(temp, settingsPath, true);
            Settings = settings;
            if (candidate != null) { lock(videoProxies) videoProxies.Clear(); Catalog?.Dispose(); Catalog = candidate; candidate = null; operations = new(Catalog); Job = null; RefreshFiles(); }
            Notification?.Invoke(new { type = "settings", data = Settings }); if (changed) Notification?.Invoke(new { type = "changed" });
        }
        finally { candidate?.Dispose(); }
    }
    public void RefreshFiles()
    {
        var index = new ConcurrentDictionary<string, MediaFile>();
        if (Catalog != null)
        {
            foreach (var plan in Catalog.All<OrganizePlan>("plan")) foreach (var item in plan.Items) index[item.File.Id] = item.File;
            foreach (var file in Catalog.Files()) index[file.Id] = file;
        }
        fileIndex = index;
    }
    public MediaFile FindFile(string id) => Catalog?.FindFile(id) ?? (fileIndex.TryGetValue(id, out var file) ? file : throw new InvalidOperationException("找不到这个文件。"));
    public string? VideoProxy(string id) { lock (videoProxies) return videoProxies.GetValueOrDefault(id); }
    public Task<string> Preview(string id, bool large) => Preview(FindFile(id), large);
    public Task<string> Preview(MediaFile file, bool large) => media.Preview(file, large, CancellationToken.None);
    private string Start(string kind, Func<IProgress<JobState>, CancellationToken, Task> work)
    {
        lock (jobGate)
        {
            RequireIdle(); var id = Guid.NewGuid().ToString("N"); cancellation?.Dispose(); cancellation = new CancellationTokenSource(); var token = cancellation.Token;
            Job = new(id, kind, "running", "准备", 0, 0); Notification?.Invoke(new { type = "job", data = Job });
            var last = DateTime.MinValue;
            var progress = new InlineProgress(state => { if ((DateTime.UtcNow - last).TotalMilliseconds < 180 && state.Completed != state.Total) return; last = DateTime.UtcNow; Job = state with { Id = id, Kind = kind }; Notification?.Invoke(new { type = "job", data = Job }); });
            task = Task.Run(async () =>
            {
                try { await work(progress, token); Job = Job! with { Status = "complete", Phase = "完成" }; }
                catch (OperationCanceledException) { Job = Job! with { Status = "cancelled", Phase = "已暂停" }; }
                catch (Exception e) { Job = Job! with { Status = "failed", Phase = "需要处理", Error = e.Message }; }
                finally { if (Catalog != null) Catalog.Put("job", id, Job); RefreshFiles(); Notification?.Invoke(new { type = "job", data = Job }); Notification?.Invoke(new { type = "changed" }); }
            });
            return id;
        }
    }
    public void Cancel() { cancellation?.Cancel(); }
    public async Task Shutdown() { Cancel(); var current = task; if (current != null) await current; await media.Shutdown(); }
    public object? Call(string command, JsonElement args)
    {
        T Read<T>() => args.Deserialize<T>(Json.Options) ?? throw new InvalidOperationException("参数不完整。");
        string Str(string key) => args.TryGetProperty(key, out var value) ? value.GetString() ?? "" : "";
        string[] Strings(string key) => args.TryGetProperty(key, out var value) ? value.Deserialize<string[]>(Json.Options) ?? [] : [];
        switch (command)
        {
            case "state": return State();
            case "settings.save": SaveSettings(Read<Settings>()); return Settings;
            case "catalog.query": return Db.Query(Read<CatalogQuery>());
            case "events.targets": return EventFolders.List(Db);
            case "catalog.events": return Db.Events(Read<CatalogQuery>());
            case "catalog.home": return Db.Overview();
            case "albums.cards": return Db.AlbumCards();
            case "catalog.scan": return Start("scan", async (p, t) => { var result = await scanner.Scan(Db.Library, p, t); await Db.ReconcileMovedFiles(result.Files, t); Db.SaveScan(result.Files); Db.Put("scan-errors", "latest", result.Errors); });
            case "catalog.errors": return Db.Get<List<string>>("scan-errors", "latest") ?? [];
            case "asset.edit":
                Db.EditAsset(Str("id"), args.TryGetProperty("favorite", out var favorite) ? favorite.GetBoolean() : null, args.TryGetProperty("tags", out _) ? Strings("tags") : null, args.TryGetProperty("coverId", out _) ? Str("coverId") : null); return true;
            case "asset.link": RequireIdle(); Db.LinkAssets(Str("target"), Strings("ids")); RefreshFiles(); return true;
            case "asset.detach":
                RequireIdle(); var detach = FindFile(Str("fileId")); Db.SaveFiles([detach with { AssetId = Guid.NewGuid().ToString("N") }]); RefreshFiles(); return true;
            case "albums.list": return Db.All<Album>("album");
            case "albums.save":
                var album = Read<Album>(); if (string.IsNullOrWhiteSpace(album.Name) || album.Name.Length > 100) throw new InvalidOperationException("相册名称应为 1–100 个字符。");
                var validAssets = Db.Files().Select(f => f.AssetId).ToHashSet(); if (album.AssetIds.Any(id => !validAssets.Contains(id))) throw new InvalidOperationException("相册包含不存在的照片。");
                album = album with { Id = string.IsNullOrEmpty(album.Id) ? Guid.NewGuid().ToString("N") : album.Id, AssetIds = album.AssetIds.Distinct().ToArray() }; Db.Put("album", album.Id, album); return album;
            case "albums.delete": Db.Remove("album", Str("id")); return true;
            case "plan.create":
                var mode = Str("mode"); if(mode is not ("import" or "migrate")) throw new InvalidOperationException("整理模式无效。"); var source = mode == "migrate" ? Db.Library : Paths.Canonical(Str("source"));
                lock (sources) if (mode != "migrate" && !sources.Contains(source)) throw new InvalidOperationException("请通过文件夹选择器选择来源。");
                if (mode == "import" && (source.Equals(Db.Library, StringComparison.OrdinalIgnoreCase) || Paths.IsInside(Db.Library, source) || Paths.IsInside(source, Db.Library))) throw new InvalidOperationException("来源与图库不能互相包含，请使用现有图库迁移预览。");
                return Start("plan", async (p, t) =>
                {
                    if (mode == "import" && Db.Count == 0 && Directory.EnumerateFileSystemEntries(Db.Library).Any(path => !Path.GetFileName(path).Equals(".medialibrary", StringComparison.OrdinalIgnoreCase))) { var initial = await scanner.Scan(Db.Library, p, t); Db.SaveScan(initial.Files); }
                    var result = await scanner.Scan(source, p, t); if (mode == "migrate") { await Db.ReconcileMovedFiles(result.Files, t); Db.SaveScan(result.Files); } new PlanBuilder(Db).Create(mode, source, result.Files, result.Errors);
                });
            case "plans.list": return Db.All<OrganizePlan>("plan").Select(p => Summary(p)).ToArray();
            case "plan.get": return Summary(Plan(Str("id")), true);
            case "plan.items":
                var sourcePlan = Plan(Str("id")); var groupId = Str("groupId"); var filter = sourcePlan.Items.AsEnumerable();
                if (groupId.Length > 0) { var ids = sourcePlan.Groups.First(g => g.Id == groupId).FileIds.ToHashSet(); filter = filter.Where(i => ids.Contains(i.File.Id)); }
                if (Str("filter").Length > 0) filter = filter.Where(i => i.Action == Str("filter"));
                var offset = args.TryGetProperty("offset", out var o) ? Math.Max(0, o.GetInt32()) : 0;
                return new { items = filter.OrderBy(i => i.File.CapturedAt).ThenBy(i => i.File.Name).Skip(offset).Take(150).ToArray(), total = filter.Count() };
            case "plan.selectRange":
                var selectionPlan = Plan(Str("id")); var selectionGroup = selectionPlan.Groups.First(g => g.Id == Str("groupId")); var groupIds = selectionGroup.FileIds.ToHashSet();
                return selectionPlan.Items.Where(i => groupIds.Contains(i.File.Id) && i.File.CapturedAt != null && string.CompareOrdinal(i.File.CapturedAt, Str("from")) >= 0 && string.CompareOrdinal(i.File.CapturedAt, Str("to") + "T23:59:59") <= 0).Select(i => i.File.Id).ToArray();
            case "plan.prepare":
                var planId = Str("id"); var groups = args.GetProperty("groups").Deserialize<List<PlanGroup>>(Json.Options) ?? [];
                return Start("prepare", async (p, t) => { await new PlanBuilder(Db).Prepare(planId, groups, p, t); });
            case "plan.save": RequireIdle(); new PlanBuilder(Db).SaveGroups(Str("id"), args.GetProperty("groups").Deserialize<List<PlanGroup>>(Json.Options) ?? []); return true;
            case "plan.split": RequireIdle(); new PlanBuilder(Db).MoveItems(Str("id"), Strings("fileIds"), null); return true;
            case "plan.keepDuplicate": RequireIdle(); new PlanBuilder(Db).PreferDuplicate(Str("id"), Str("fileId")); return true;
            case "plan.detach": RequireIdle(); new PlanBuilder(Db).Detach(Str("id"), Strings("fileIds")); return true;
            case "plan.move": RequireIdle(); new PlanBuilder(Db).MoveItems(Str("id"), Strings("fileIds"), Str("target")); return true;
            case "plan.date": RequireIdle(); new PlanBuilder(Db).ConfirmDate(Str("id"), Strings("fileIds"), Str("date"), Str("basis").Length > 0 ? Str("basis") : "manual"); RefreshFiles(); return true;
            case "plan.execute":
                RequireWrite(); var executeId = Str("id"); var revision = args.GetProperty("revision").GetInt32();
                if (!args.TryGetProperty("confirmed", out var confirm) || !confirm.GetBoolean()) throw new InvalidOperationException("请确认具体整理预览。");
                return Start("execute", (p, t) => operations!.Execute(executeId, revision, p, t));
            case "plan.undo": RequireWrite(); var undoId = Str("id"); return Start("undo", (p, t) => operations!.Undo(undoId, p, t));
            case "trash.restore": RequireWrite(); var restoreId = Str("fileId"); return Start("restore", (_, t) => operations!.Restore(restoreId, t));
            case "trash.purge": RequireWrite(); var purgeIds = Strings("fileIds"); var confirmation = Str("confirmation"); return Start("purge", (_, t) => operations!.Purge(purgeIds, confirmation, t));
            case "jobs.cancel":
                if(Str("id").Length>0 && Str("id")!=Job?.Id)return false;
                Cancel(); return true;
            case "jobs.list": return Db.All<JobState>("job");
            case "media.compatible":
                var videoId = Str("fileId"); return Start("video", async (p, t) => { p.Report(new(videoId,"video","running","生成兼容预览",0,0)); var result = await media.CompatibleVideo(FindFile(videoId), t); lock (videoProxies) videoProxies[videoId] = result; });
            default: throw new InvalidOperationException("不支持的操作。");
        }
    }
    public void ExportBackup(string destination) { RequireIdle(); Db.Backup(destination); }
    public void RestoreBackup(string source)
    {
        RequireIdle(); RequireWrite();
        using (var check = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = source, Mode = SqliteOpenMode.ReadOnly }.ToString()))
        {
            check.Open(); using var command = check.CreateCommand(); command.CommandText = "PRAGMA integrity_check";
            if (command.ExecuteScalar()?.ToString() != "ok") throw new InvalidDataException("备份文件完整性检查未通过。");
            command.CommandText = "SELECT version FROM schema_info"; if (Convert.ToInt32(command.ExecuteScalar()) != 1) throw new InvalidDataException("不支持此备份版本。");
        }
        var stage = Path.Combine(DataRoot, "RestoreStaging", Guid.NewGuid().ToString("N")); Directory.CreateDirectory(stage); File.Copy(source, Path.Combine(stage, "catalog.db"), false);
        using var candidate = new Catalog(Settings.Library, stage);
        var currentById = Db.Files().ToDictionary(f => f.Id);
        var restoredFiles = candidate.Files();
        foreach (var file in restoredFiles)
        {
            if (currentById.TryGetValue(file.Id, out var current) && File.Exists(current.Path))
            {
                file.Path = current.Path; file.Size = current.Size; file.ModifiedTicks = current.ModifiedTicks; file.Hash = current.Hash; file.Trashed = current.Trashed; file.Missing = false; file.Event = current.Event; file.Collection = current.Collection;
            }
            else file.Missing = !File.Exists(file.Path);
        }
        candidate.SaveFiles(restoredFiles);
        foreach (var file in candidate.Files()) Paths.RequireInside(Settings.Library, file.Path);
        var plans = candidate.All<OrganizePlan>("plan").ToDictionary(p => p.Id);
        foreach (var plan in plans.Values)
        {
            if (plan.Library != Settings.Library || plan.Mode is not ("import" or "migrate") || plan.Mode == "migrate" && plan.Source != Settings.Library) throw new InvalidDataException("备份中的整理范围不合法。");
            foreach (var item in plan.Items) { Paths.RequireInside(item.PreserveName ? Settings.Library : plan.Source, item.File.Path); if (item.Destination != null) Paths.RequireInside(Settings.Library, item.Destination); }
            if (plan.Status is "draft" or "ready" or "preparing") { plan.Status = "stale"; plan.Revision++; candidate.Put("plan", plan.Id, plan); }
        }
        foreach (var journal in candidate.All<JournalEntry>("journal"))
        {
            if (!plans.TryGetValue(journal.PlanId, out var plan) || journal.Action is not ("copy" or "move" or "trash")) throw new InvalidDataException("备份中的恢复记录不完整。");
            Paths.RequireInside(Settings.Library, journal.Destination); Paths.RequireInside(journal.Action == "copy" ? plan.Source : Settings.Library, journal.Source);
            if (journal.Action != "copy") Paths.RequireInside(Settings.Library, journal.Source);
        }
        var backupDir = Path.Combine(Db.DataDirectory, "Backups"); Directory.CreateDirectory(backupDir);
        var backup = Path.Combine(backupDir, "before-restore-" + DateTime.Now.ToString("yyyyMMddHHmmss") + ".db"); var database = Db.DatabasePath;
        Db.Backup(backup); Db.Dispose(); Catalog = null;
        try { candidate.Backup(database); OpenCatalog(); }
        catch { using var original = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = backup }.ToString()); original.Open(); using var destination = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = database }.ToString()); destination.Open(); original.BackupDatabase(destination); OpenCatalog(); throw; }
        Notification?.Invoke(new { type = "changed" });
    }
    public OrganizePlan Plan(string id) => Db.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到整理计划。");
    private static object Summary(OrganizePlan p, bool details = false) => new { p.Id, p.Mode, p.Source, p.Library, p.CreatedAt, p.Status, p.Revision, count = p.Items.Count, bytes = p.Items.Sum(i => i.File.Size), actions = p.Items.GroupBy(i => i.Action).ToDictionary(g => g.Key, g => g.Count()), groups = details ? p.Groups : null, errors = details ? p.Errors : null };
    public void Dispose() { cancellation?.Dispose(); media.Dispose(); Catalog?.Dispose(); }
    private sealed class InlineProgress(Action<JobState> action) : IProgress<JobState> { public void Report(JobState value) => action(value); }
}
