using System.Diagnostics;
using MediaLibrary.Core;

if (args.Length < 3) throw new ArgumentException("Usage: MediaLibrary.Audit <read-only-library> <report-directory> <tools-directory>");
var root = Paths.Canonical(args[0]); var output = Paths.Canonical(args[1]); var tools = Paths.Canonical(args[2]);
if (output == root || Paths.IsInside(root, output)) throw new InvalidOperationException("Audit output must be outside the library.");
Directory.CreateDirectory(output); var watch = Stopwatch.StartNew(); int last = -1;
var progress = new Progress<JobState>(s => { var percent = s.Total == 0 ? 0 : (int)(s.Completed * 100 / s.Total); if (percent / 10 != last) { last = percent / 10; Console.WriteLine($"Metadata {s.Completed}/{s.Total}"); } });
var scanner = new MetadataScanner(Path.Combine(tools, "exiftool", "exiftool.exe"));
List<MediaFile> files; List<string> errors;
if (args.Length >= 5 && args[3] == "--from-index")
{
    if (Paths.IsInside(root, args[4])) throw new InvalidOperationException("Audit index must be outside the media library.");
    using var sourceCatalog = new Catalog(root, args[4]); files = sourceCatalog.Files(); errors = []; MetadataScanner.Associate(files);
}
else { var scanned = await scanner.Scan(root, progress, default); files = scanned.Files; errors = scanned.Errors; }
var result = (Files: files, Errors: errors); var metadataSeconds = watch.Elapsed.TotalSeconds;
using var catalog = new Catalog(root, Path.Combine(output, "Index")); catalog.SaveScan(result.Files);
var queryWatch = Stopwatch.StartNew(); var page = catalog.Query(new()); queryWatch.Stop();
using var media = new MediaService(Path.Combine(tools, "exiftool", "exiftool.exe"), Path.Combine(tools, "ffmpeg.exe"), Path.Combine(output, "Previews"));
var checks = new List<object>();
foreach (var extension in new[] { ".jpg", ".nef", ".raf", ".dng", ".heic", ".mov", ".mp4", ".psd" })
{
    var file = result.Files.FirstOrDefault(f => f.Extension == extension && (extension != ".mp4" || f.Path.Contains("20261001DJI"))) ?? result.Files.FirstOrDefault(f => f.Extension == extension);
    if (file == null) continue;
    var sw = Stopwatch.StartNew();
    try { var preview = await media.Preview(file, true, default); checks.Add(new { extension, ok = true, bytes = new FileInfo(preview).Length, seconds = sw.Elapsed.TotalSeconds }); }
    catch (Exception e) { checks.Add(new { extension, ok = false, error = e.Message, seconds = sw.Elapsed.TotalSeconds }); }
}
await media.Shutdown();
var live = result.Files.Where(f => !string.IsNullOrEmpty(f.ContentId)).GroupBy(f => f.ContentId).Count(g => g.Any(f => f.Kind == "photo") && g.Any(f => f.Kind == "video"));
var observedChanges = result.Files.Count(file => { var info = new FileInfo(file.Path); return !info.Exists || info.Length != file.Size || info.LastWriteTimeUtc.Ticks != file.ModifiedTicks; });
var djiFiles = result.Files.Where(f => f.Path.Contains("20261001DJI", StringComparison.OrdinalIgnoreCase)).ToArray();
var report = new { files = result.Files.Count, bytes = result.Files.Sum(f => f.Size), assets = page.Total, allAssets = result.Files.Select(f => f.AssetId).Distinct().Count(), livePhotoIdentifiers = live, dateReview = result.Files.Count(f => f.NeedsReview), errors = result.Errors, metadataSeconds, firstQueryMilliseconds = queryWatch.Elapsed.TotalMilliseconds, previews = checks, readOnly = true, observedFileSizeOrTimeChanges = observedChanges, djiGroups = djiFiles.GroupBy(f=>f.AssetId).Select(g=>g.Count()).GroupBy(n=>n).ToDictionary(g=>g.Key,g=>g.Count()), reusedMetadataIndex = args.Length>=5 };
File.WriteAllText(Path.Combine(output, "audit.json"), Json.Write(report)); Console.WriteLine(Json.Write(report));
