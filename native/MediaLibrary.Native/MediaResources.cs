using System.Globalization;
using MediaLibrary.Core;

namespace MediaLibrary.Native;

internal sealed record ResourceFile(string Path, string Mime, long Length, string ModifiedTicks, string Id, string Kind);

internal static class MediaResources
{
    internal static MediaFile Find(ApplicationService service, string id)
    {
        if (id.Length != 32 || !id.All(Uri.IsHexDigit)) throw new InvalidOperationException("无效媒体标识。");
        var file = service.FindFile(id);
        var library = Paths.Canonical(service.Settings.Library);
        var allowed = Paths.IsInside(library, file.Path);
        if (allowed) Paths.RequireInside(library, file.Path);
        else if (service.Catalog != null)
        {
            foreach (var plan in service.Catalog.All<OrganizePlan>("plan"))
            {
                if (plan.Mode != "import" || !Paths.Canonical(plan.Library).Equals(library, StringComparison.OrdinalIgnoreCase)) continue;
                if (!plan.Items.Any(item => item.File.Id == id && item.File.Path.Equals(file.Path, StringComparison.OrdinalIgnoreCase))) continue;
                Paths.RequireInside(plan.Source, file.Path);
                allowed = true;
                break;
            }
        }
        if (!allowed) throw new InvalidOperationException("媒体不属于当前图库或已保存的导入预览。");
        RequireUnchanged(file);
        return file;
    }

    internal static void RequireUnchanged(MediaFile file)
    {
        var info = new FileInfo(file.Path);
        if (!info.Exists) throw new FileNotFoundException("原文件暂时不可用。");
        if (info.Length != file.Size || info.LastWriteTimeUtc.Ticks != file.ModifiedTicks)
            throw new IOException("媒体已发生变化，请重新扫描后查看。");
    }

    internal static ResourceFile Describe(string path, string mime, MediaFile file, string kind)
    {
        var info = new FileInfo(path);
        if (!info.Exists || info.Length <= 0) throw new IOException("媒体资源暂时不可用。");
        return new(path, mime, info.Length, info.LastWriteTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture), file.Id, kind);
    }

    internal static string VideoMime(string extension) => extension switch
    {
        ".mov" => "video/quicktime",
        ".webm" => "video/webm",
        ".mkv" => "video/x-matroska",
        ".avi" => "video/x-msvideo",
        ".wmv" => "video/x-ms-wmv",
        _ => "video/mp4"
    };
}
