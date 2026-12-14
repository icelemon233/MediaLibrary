using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;

namespace MediaLibrary.Core;

public sealed class MediaService(string exifTool, string ffmpeg, string cacheDirectory) : IDisposable
{
    private readonly SemaphoreSlim slots = new(3);
    private readonly ConcurrentDictionary<string, Lazy<Task<string>>> tasks = new();
    private readonly CancellationTokenSource lifetime = new();
    public Task<string> Preview(MediaFile file, bool large, CancellationToken token)
    {
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(file.Id + ":" + file.Size + ":" + file.ModifiedTicks + ":" + large))).ToLowerInvariant();
        return tasks.GetOrAdd(key, _ => new Lazy<Task<string>>(() => Generate(file, key, large, token))).Value;
    }
    private async Task<string> Generate(MediaFile file, string key, bool large, CancellationToken token)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, lifetime.Token); linked.CancelAfter(TimeSpan.FromSeconds(45)); token = linked.Token;
        Directory.CreateDirectory(cacheDirectory); var output = Path.Combine(cacheDirectory, key + ".jpg");
        if (File.Exists(output) && new FileInfo(output).Length > 0) return output;
        await slots.WaitAsync(token);
        string? embedded = null;
        try
        {
            var input = file.Path;
            if (!File.Exists(input)) throw new FileNotFoundException("原文件暂时不可用。");
            if (file.Kind == "raw")
            {
                embedded = Path.Combine(cacheDirectory, key + ".embedded.jpg");
                foreach (var tag in new[] { "PreviewImage", "JpgFromRaw", "ThumbnailImage" })
                {
                    await using (var stream = new FileStream(embedded, FileMode.Create, FileAccess.Write, FileShare.None)) await MetadataScanner.Run(exifTool, ["-b", "-" + tag, file.Path], token, stream);
                    if (new FileInfo(embedded).Length > 0) break;
                }
                if (new FileInfo(embedded).Length == 0) throw new IOException("这个 RAW 没有可读取的内嵌预览。"); input = embedded;
            }
            else if (file.Extension is ".heic" or ".heif")
            {
                // FFmpeg assembles HEIF image grids with its own complex graph; scale a decoded frame separately.
                embedded = Path.Combine(cacheDirectory, key + ".decoded.png");
                await MetadataScanner.Run(ffmpeg, ["-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1", "-y", "-i", input, "-frames:v", "1", "-update", "1", embedded], token);
                input = embedded;
            }
            var args = new List<string> { "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1", "-filter_threads", "1", "-y" };
            if (file.Kind == "video") args.AddRange(["-ss", file.Duration > 3 ? "1" : "0"]);
            args.AddRange(["-i", input, "-frames:v", "1", "-vf", "scale=" + (large ? "2560" : "480") + ":" + (large ? "2560" : "480") + ":force_original_aspect_ratio=decrease", "-q:v", "3", "-update", "1", output + ".tmp.jpg"]);
            await MetadataScanner.Run(ffmpeg, args, token);
            File.Move(output + ".tmp.jpg", output, true); return output;
        }
        catch { tasks.TryRemove(key, out _); throw; }
        finally { if (embedded != null && File.Exists(embedded)) File.Delete(embedded); if (File.Exists(output + ".tmp.jpg")) File.Delete(output + ".tmp.jpg"); slots.Release(); }
    }
    public async Task<string> CompatibleVideo(MediaFile file, CancellationToken token)
    {
        if (file.Kind != "video") throw new InvalidOperationException("这不是视频文件。");
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("compatible-v1:" + file.Id + ":" + file.Size + ":" + file.ModifiedTicks))).ToLowerInvariant();
        Directory.CreateDirectory(cacheDirectory); var output = Path.Combine(cacheDirectory, key + ".mp4"); if (File.Exists(output)) return output;
        var temp = output + ".partial.mp4";
        try
        {
            await MetadataScanner.Run(ffmpeg, ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", file.Path, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "fast", "-threads", "2", "-crf", "24", "-vf", "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", temp], token);
            File.Move(temp, output, false); return output;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public async Task Shutdown()
    {
        lifetime.Cancel(); try { await Task.WhenAll(tasks.Values.Where(t => t.IsValueCreated).Select(t => t.Value)); } catch (Exception e) when (e is OperationCanceledException or IOException) { }
    }
    public void Dispose() { lifetime.Cancel(); lifetime.Dispose(); }
}
