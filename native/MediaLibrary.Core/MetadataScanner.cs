using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace MediaLibrary.Core;

public sealed class MetadataScanner(string exifTool)
{
    public static readonly HashSet<string> Photos = [".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".tif", ".tiff", ".gif", ".bmp", ".psd", ".avif"];
    public static readonly HashSet<string> Raws = [".nef", ".raf", ".dng", ".arw", ".cr2", ".cr3", ".orf", ".rw2"];
    public static readonly HashSet<string> Videos = [".mp4", ".mov", ".m4v", ".avi", ".mkv", ".mts"];
    public static readonly HashSet<string> Companions = [".lrf", ".thm", ".scr", ".xmp", ".aae", ".srt"];
    public static string Kind(string extension) => Photos.Contains(extension) ? "photo" : Raws.Contains(extension) ? "raw" : Videos.Contains(extension) ? "video" : "attachment";
    public static async Task<string> Run(string executable, IEnumerable<string> arguments, CancellationToken token, Stream? binaryOutput = null)
    {
        var info = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        info.Environment["LC_ALL"] = "C"; info.Environment["LC_CTYPE"] = "C"; info.Environment["LANG"] = "C";
        info.Environment.Remove("FFREPORT");
        var values = arguments.ToArray();
        var isExifTool = Path.GetFileNameWithoutExtension(executable).Equals("exiftool", StringComparison.OrdinalIgnoreCase);
        if (isExifTool)
        {
            info.RedirectStandardInput = true; info.StandardInputEncoding = new UTF8Encoding(false);
            foreach (var arg in new[] { "-config", "", "-charset", "filename=UTF8", "-@", "-" }) info.ArgumentList.Add(arg);
        }
        else
        {
            if (Path.GetFileNameWithoutExtension(executable).Equals("ffmpeg", StringComparison.OrdinalIgnoreCase))
                foreach (var arg in new[] { "-protocol_whitelist", "file,pipe", "-format_whitelist", "image2,image2pipe,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpegtsraw,m4v,mjpeg,jpeg_pipe,jpegls_pipe,png_pipe,apng,gif,gif_pipe,bmp_pipe,webp_pipe,webp_anim,tiff_pipe,psd_pipe" }) info.ArgumentList.Add(arg);
            for (var n = 0; n < values.Length; n++)
            {
                if (values[n] == "-i" && n + 1 < values.Length && Path.GetExtension(values[n + 1]).ToLowerInvariant() is ".jpg" or ".jpeg" or ".png")
                    foreach (var option in new[] { "-f", "image2", "-pattern_type", "none" }) info.ArgumentList.Add(option);
                info.ArgumentList.Add(values[n]);
            }
        }
        using var process = Process.Start(info) ?? throw new IOException("无法启动媒体读取工具。");
        using var registration = token.Register(() => { try { if (!process.HasExited) process.Kill(true); } catch (InvalidOperationException) { } });
        try
        {
            if (isExifTool) { await process.StandardInput.WriteAsync((string.Join('\n', values) + "\n").AsMemory(), token); await process.StandardInput.FlushAsync(token); process.StandardInput.Close(); }
            var errorTask = process.StandardError.ReadToEndAsync(token); string output;
            if (binaryOutput != null) { await process.StandardOutput.BaseStream.CopyToAsync(binaryOutput, token); output = ""; }
            else output = await process.StandardOutput.ReadToEndAsync(token);
            await process.WaitForExitAsync(token); var error = await errorTask;
            if (process.ExitCode != 0 && string.IsNullOrWhiteSpace(output)) throw new IOException("媒体工具读取失败：" + error[..Math.Min(error.Length, 300)]);
            return output;
        }
        finally { if (!process.HasExited) { process.Kill(true); await process.WaitForExitAsync(CancellationToken.None); } }
    }
    public async Task<(List<MediaFile> Files, List<string> Errors)> Scan(string root, IProgress<JobState>? progress, CancellationToken token)
    {
        root = Paths.Canonical(root); if (!Directory.Exists(root)) throw new DirectoryNotFoundException("所选文件夹不存在。"); Paths.RejectLinks(root, root);
        var paths = new List<string>(); var errors = new List<string>(); var directories = new Stack<string>(); directories.Push(root);
        while (directories.TryPop(out var directory))
        {
            token.ThrowIfCancellationRequested();
            try
            {
                foreach (var path in Directory.EnumerateFileSystemEntries(directory))
                {
                    var attributes = File.GetAttributes(path);
                    if ((attributes & FileAttributes.ReparsePoint) != 0) { errors.Add("已跳过链接：" + Path.GetRelativePath(root, path)); continue; }
                    if ((attributes & FileAttributes.Directory) != 0) { if (!Path.GetFileName(path).Equals(".medialibrary", StringComparison.OrdinalIgnoreCase) && !Path.GetFileName(path).StartsWith('.')) directories.Push(path); }
                    else if (!Path.GetFileName(path).Equals("Thumbs.db", StringComparison.OrdinalIgnoreCase) && !Path.GetFileName(path).Equals("desktop.ini", StringComparison.OrdinalIgnoreCase)) paths.Add(path);
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { errors.Add(Path.GetRelativePath(root, directory) + "：" + e.Message); }
        }
        var files = new List<MediaFile>(); int finished = 0;
        await Parallel.ForEachAsync(paths.Chunk(75), new ParallelOptions { MaxDegreeOfParallelism = 2, CancellationToken = token }, async (batch, batchToken) =>
        {
            batchToken.ThrowIfCancellationRequested(); var metadata = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var candidates = batch.Where(path => Kind(Path.GetExtension(path).ToLowerInvariant()) != "attachment").ToArray();
                var args = new List<string> { "-json", "-fast2", "-api", "QuickTimeUTC=1", "-charset", "filename=UTF8", "-DateTimeOriginal", "-CreationDate", "-CreateDate", "-MediaCreateDate", "-OffsetTimeOriginal", "-Model", "-Make", "-ImageWidth", "-ImageHeight", "-ContentIdentifier", "-Duration", "-FileType", "-n" };
                if (candidates.Length > 0)
                {
                    using var json = JsonDocument.Parse(await Run(exifTool, args.Concat(candidates), batchToken));
                    foreach (var record in json.RootElement.EnumerateArray()) if (record.TryGetProperty("SourceFile", out var path)) metadata[Path.GetFullPath(path.GetString()!)] = record.Clone();
                    // MakerNotes/QuickTime trailing metadata are required for Apple asset identifiers.
                    var detailed = candidates.Where(path =>
                    {
                        var extension = Path.GetExtension(path).ToLowerInvariant(); metadata.TryGetValue(path, out var record);
                        string? Field(string name) => record.ValueKind == JsonValueKind.Object && record.TryGetProperty(name, out var value) ? value.ToString() : null;
                        return extension is ".heic" or ".heif" || extension == ".mov" && new FileInfo(path).Length < 256L * 1024 * 1024 || string.Equals(Field("Make"), "Apple", StringComparison.OrdinalIgnoreCase) || extension is ".jpg" or ".jpeg" && Field("Model") == null && Field("Make") == null;
                    }).ToArray();
                    if (detailed.Length > 0)
                    {
                        args[1] = "-fast"; using var rich = JsonDocument.Parse(await Run(exifTool, args.Concat(detailed), batchToken));
                        foreach (var record in rich.RootElement.EnumerateArray()) if (record.TryGetProperty("SourceFile", out var path)) metadata[Path.GetFullPath(path.GetString()!)] = record.Clone();
                    }
                }
            }
            catch (Exception e) when (e is IOException or JsonException) { lock (errors) errors.Add("这一批的元数据读取失败：" + e.Message); }
            foreach (var path in batch)
            {
                try
                {
                    var info = new FileInfo(path); var ext = info.Extension.ToLowerInvariant(); metadata.TryGetValue(path, out var meta);
                    string? Value(string key) => meta.ValueKind == JsonValueKind.Object && meta.TryGetProperty(key, out var value) ? value.ToString() : null;
                    var embedded = Paths.ParseCapture(Value("DateTimeOriginal") ?? Value("CreationDate") ?? Value("CreateDate") ?? Value("MediaCreateDate"));
                    var named = Paths.DateFromName(info.Name);
                    var captured = embedded ?? named;
                    var relative = Path.GetRelativePath(root, path); var pieces = new[] { Path.GetFileName(root) }.Concat(relative.Split(Path.DirectorySeparatorChar)).ToArray();
                    var model = Value("Model");
                    if (string.IsNullOrWhiteSpace(model)) { var match = Regex.Match(info.Name, @"^\d{8}_\d{6}_(.+)_\d+\."); if (match.Success) model = match.Groups[1].Value; }
                    var collection = pieces.Any(p => p.Equals("Screenshots", StringComparison.OrdinalIgnoreCase) || p.Contains("截图")) || info.Name.StartsWith("Screenshot", StringComparison.OrdinalIgnoreCase) ? "screenshots" : pieces.Any(p => p.Equals("Downloads", StringComparison.OrdinalIgnoreCase)) ? "downloads" : "library";
                    var eventName = pieces.FirstOrDefault(p => Regex.IsMatch(p, @"^\d{4}-\d{2}-\d{2}(?:~[^_]+)?_.+|^\d{4}-\d{2}_日常$"));
                    if (eventName == null) eventName = pieces.FirstOrDefault(p => Regex.IsMatch(p, @"^20\d{6}[^\d_].+"));
                    var file = new MediaFile { Path = path, OriginalPath = path, Size = info.Length, ModifiedTicks = info.LastWriteTimeUtc.Ticks, Kind = Kind(ext), Role = Companions.Contains(ext) ? "companion" : Regex.IsMatch(relative, @"(?i)(edited|exports?|修图|成品|发朋友圈|[\\/]选[\\/])") ? "edited" : "original", CapturedAt = captured?.ToString("yyyy-MM-ddTHH:mm:ss"), DateSource = embedded.HasValue ? "metadata" : named.HasValue ? "filename" : "unknown", Camera = Paths.Device(model ?? "Unknown"), ContentId = Value("ContentIdentifier"), Width = int.TryParse(Value("ImageWidth"), out var width) ? width : 0, Height = int.TryParse(Value("ImageHeight"), out var height) ? height : 0, Duration = double.TryParse(Value("Duration"), CultureInfo.InvariantCulture, out var duration) ? duration : 0, Collection = collection, Event = eventName ?? "", NeedsReview = !captured.HasValue || (embedded.HasValue && named.HasValue && embedded.Value.Date != named.Value.Date && Math.Abs((embedded.Value - named.Value).TotalHours) > 14), ReviewReason = !captured.HasValue ? "未找到可靠的拍摄日期" : null };
                    file.MetadataTime = embedded?.ToString("yyyy-MM-ddTHH:mm:ss"); file.FilenameTime = named?.ToString("yyyy-MM-ddTHH:mm:ss");
                    if (embedded.HasValue && named.HasValue && Math.Abs((embedded.Value - named.Value).TotalSeconds) > 2) { file.NeedsReview = true; file.ReviewReason = $"元数据 {embedded:yyyy-MM-dd HH:mm:ss}，文件名 {named:yyyy-MM-dd HH:mm:ss}，请确认时间依据"; }
                    if (!double.IsFinite(file.Duration)) file.Duration = 0;
                    if (file.Kind == "attachment" && !Companions.Contains(ext)) { file.NeedsReview = true; file.ReviewReason = "附属文件需确认归属，保留原文件"; }
                    lock (files) files.Add(file);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { lock (errors) errors.Add(Path.GetRelativePath(root, path) + "：" + e.Message); }
            }
            var count = Interlocked.Add(ref finished, batch.Length); progress?.Report(new("", "scan", "running", "读取拍摄信息", count, paths.Count));
        });
        files.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Path, b.Path));
        Associate(files); return (files, errors);
    }
    public static void Associate(List<MediaFile> files)
    {
        var parents = Enumerable.Range(0, files.Count).ToArray();
        int Find(int n) { while (parents[n] != n) { parents[n] = parents[parents[n]]; n = parents[n]; } return n; }
        void Join(int a, int b) { parents[Find(b)] = Find(a); }
        var stems = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase); var identifiers = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < files.Count; i++)
        {
            var file = files[i];
            if (file.Kind != "attachment" || file.Role == "companion")
            {
                var directory = Path.GetDirectoryName(file.Path)!;
                if (file.Role == "companion") directory = Regex.Replace(directory, @"(?i)[\\/]MISC[\\/]THM[\\/]", Path.DirectorySeparatorChar + "DCIM" + Path.DirectorySeparatorChar);
                var stem = directory + "|" + Regex.Replace(Path.GetFileNameWithoutExtension(file.Path), @"(?i)([-_](edited|edit|export|修图|成品))+$", "");
                if (stems.TryGetValue(stem, out var peer)) Join(i, peer); else stems[stem] = i;
            }
            if (!string.IsNullOrWhiteSpace(file.ContentId)) { if (identifiers.TryGetValue(file.ContentId, out var peer)) Join(i, peer); else identifiers[file.ContentId] = i; }
        }
        foreach (var group in Enumerable.Range(0, files.Count).GroupBy(Find))
        {
            var id = Guid.NewGuid().ToString("N"); foreach (var file in group.Select(i => files[i])) file.AssetId = id;
        }
        UpdateCompanions(files);
    }
    public static void UpdateCompanions(IEnumerable<MediaFile> files)
    {
        foreach (var group in files.GroupBy(f => f.AssetId))
        {
            var primary = group.Where(f => !f.Missing && f.Kind != "attachment").OrderBy(f => f.Kind == "photo" ? 0 : f.Kind == "raw" ? 1 : 2).FirstOrDefault();
            foreach (var file in group.Where(f => f.Role == "companion"))
            {
                file.AssociationNeedsReview = primary == null;
                if (primary == null) { file.NeedsReview = true; file.ReviewReason = "未找到关联的原片或视频，保留待确认"; continue; }
                file.CapturedAt = primary.CapturedAt; file.MetadataTime ??= primary.MetadataTime; file.FilenameTime ??= primary.FilenameTime; file.Camera = primary.Camera; file.DateSource = "associated"; file.NeedsReview = primary.NeedsReview; file.ReviewReason = primary.ReviewReason;
            }
        }
    }
}
