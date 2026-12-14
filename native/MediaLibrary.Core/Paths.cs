using System.Globalization;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace MediaLibrary.Core;

public static partial class Paths
{
    public static string Canonical(string value) => string.IsNullOrWhiteSpace(value) ? throw new ArgumentException("文件夹路径不能为空。") : Path.GetFullPath(value).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    public static void ValidateLibrary(string value)
    {
        var path = Canonical(value);
        if (path.Equals(Canonical(Path.GetPathRoot(path)!), StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("请选择独立的图库文件夹，不能使用磁盘根目录。");
        foreach (var protectedRoot in new[] { Environment.GetFolderPath(Environment.SpecialFolder.Windows), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) }.Where(p => !string.IsNullOrEmpty(p)))
            if (path.Equals(Canonical(protectedRoot), StringComparison.OrdinalIgnoreCase) || (protectedRoot != Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) && IsInside(protectedRoot, path))) throw new InvalidOperationException("图库不能使用系统目录或用户资料根目录。");
        RejectLinks(Path.GetPathRoot(path)!, path);
    }
    public static bool IsInside(string root, string path) => Canonical(path).StartsWith(Canonical(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    public static void RequireInside(string root, string path)
    {
        if (!IsInside(root, path)) throw new InvalidOperationException("路径不在所选目录内。");
        RejectLinks(root, path);
    }
    public static void RejectLinks(string root, string path)
    {
        string? cursor = Canonical(path);
        var stop = Canonical(root);
        while (cursor != null)
        {
            if ((File.Exists(cursor) || Directory.Exists(cursor)) && (File.GetAttributes(cursor) & FileAttributes.ReparsePoint) != 0) throw new InvalidOperationException("不处理符号链接或目录联接。");
            if (cursor.Equals(stop, StringComparison.OrdinalIgnoreCase)) break;
            cursor = Path.GetDirectoryName(cursor);
        }
    }
    public static string SafeName(string value, string fallback = "日常")
    {
        var invalid = Path.GetInvalidFileNameChars();
        var clean = new string(value.Trim().Select(c => invalid.Contains(c) || char.IsControl(c) ? '_' : c).ToArray()).TrimEnd('.', ' ');
        if (string.IsNullOrWhiteSpace(clean)) return fallback;
        if (ReservedName().IsMatch(clean)) clean = "_" + clean;
        return clean.Length > 90 ? clean[..90] : clean;
    }
    public static string Device(string value) => SafeName(Regex.Replace(value.Trim(), @"\s+", ""), "Unknown");
    public static DateTime? ParseCapture(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var normalized = value.Length >= 10 ? value[..10].Replace(':', '-') + value[10..] : value;
        if (DateTime.TryParse(normalized[..Math.Min(normalized.Length, 19)], CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) && date.Year >= 1900 && date.Year <= DateTime.Now.Year + 1) return DateTime.SpecifyKind(date, DateTimeKind.Unspecified);
        return null;
    }
    public static DateTime? DateFromName(string name)
    {
        var match = FileDate().Match(name);
        if (!match.Success) return null;
        var value = string.Concat(match.Groups.Cast<Group>().Skip(1).Select(g => g.Value));
        return DateTime.TryParseExact(value, "yyyyMMddHHmmss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dt) ? dt : null;
    }
    public static string Folder(PlanGroup group)
    {
        if (!DateTime.TryParseExact(group.Start, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start) || start == DateTime.MinValue) throw new InvalidOperationException("请确认开始日期。");
        if (group.Category != "event") return group.Category switch
        {
            "screenshots" => Path.Combine("Screenshots", start.ToString("yyyy-MM")),
            "downloads" => Path.Combine("Downloads", start.ToString("yyyy-MM")),
            "daily" => start.ToString("yyyy-MM") + "_日常",
            _ => throw new InvalidOperationException("未知归档类别。")
        };
        var end = start;
        if (!string.IsNullOrEmpty(group.End) && group.End != "0001-01-01" && !DateTime.TryParseExact(group.End, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out end)) throw new InvalidOperationException("请确认结束日期。");
        if (end < start) throw new InvalidOperationException("结束日期不能早于开始日期。");
        return start.ToString("yyyy-MM-dd") + (start == end ? "" : "~" + end.ToString(start.Year == end.Year ? "MM-dd" : "yyyy-MM-dd")) + "_" + SafeName(group.Name);
    }
    public static async Task<string> Hash(string path, CancellationToken token = default)
    {
        await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
        return Convert.ToHexString(await SHA256.HashDataAsync(stream, token)).ToLowerInvariant();
    }
    [GeneratedRegex(@"^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)", RegexOptions.IgnoreCase)] private static partial Regex ReservedName();
    [GeneratedRegex(@"(?<!\d)(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)[T_ -]?([0-2]\d)[-_:]?([0-5]\d)[-_:]?([0-5]\d)(?!\d)")] private static partial Regex FileDate();
}
