using System.Globalization;
using System.Text.RegularExpressions;

namespace MediaLibrary.Core;

public sealed record EventFolder(string Folder, string Name, string Start, string End, int Count);

public static class EventFolders
{
    public static EventFolder? Parse(string folder, int count = 0)
    {
        var match = Regex.Match(folder, @"^(\d{4}-\d{2}-\d{2})(?:~([^_]+))?_(.+)$");
        if (!match.Success || !DateTime.TryParseExact(match.Groups[1].Value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)) return null;
        var endText = match.Groups[2].Success ? match.Groups[2].Value : match.Groups[1].Value;
        if (endText.Length == 5) endText = start.Year.ToString("D4") + "-" + endText;
        if (!DateTime.TryParseExact(endText, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var end) || end < start) return null;
        return new(folder, match.Groups[3].Value, start.ToString("yyyy-MM-dd"), end.ToString("yyyy-MM-dd"), count);
    }
    public static EventFolder[] List(Catalog catalog) => catalog.Files().Where(f => !f.Trashed && !f.Missing).GroupBy(f => Path.GetRelativePath(catalog.Library, f.Path).Split(Path.DirectorySeparatorChar)[0]).Select(g => Parse(g.Key, g.Select(f => f.AssetId).Distinct().Count())).OfType<EventFolder>().OrderByDescending(e => e.Start).ToArray();
    public static void RemoveExpandedItems(OrganizePlan plan, List<PlanGroup> groups)
    {
        if (plan.Mode != "import") return;
        var ids = plan.Items.Where(i => i.PreserveName).Select(i => i.File.Id).ToHashSet(); plan.Items.RemoveAll(i => i.PreserveName);
        foreach (var group in groups) group.FileIds = group.FileIds.Where(id => !ids.Contains(id)).ToArray();
    }
    public static void Expand(OrganizePlan plan, List<MediaFile> existing)
    {
        if (plan.Mode != "import") return;
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var group in plan.Groups.Where(g => g.Confirmed && !string.IsNullOrEmpty(g.ExistingFolder)))
        {
            if (group.Category != "event" || Path.GetFileName(group.ExistingFolder) != group.ExistingFolder || !folders.Add(group.ExistingFolder!)) throw new InvalidOperationException("同一个已有事件只能对应一个分组，请合并分组后重试。");
            var parsed = Parse(group.ExistingFolder!) ?? throw new InvalidOperationException("请选择有效的已有事件。");
            var directory = Path.Combine(plan.Library, parsed.Folder); Paths.RequireInside(plan.Library, directory);
            if (!Directory.Exists(directory)) throw new DirectoryNotFoundException("已有事件的位置发生变化，请重新扫描图库。");
            group.Start = string.CompareOrdinal(group.Start, parsed.Start) < 0 && !string.IsNullOrEmpty(group.Start) && group.Start != "0001-01-01" ? group.Start : parsed.Start;
            group.End = string.CompareOrdinal(group.End, parsed.End) > 0 ? group.End : parsed.End;
            if (string.IsNullOrWhiteSpace(group.Name)) group.Name = parsed.Name;
            var originals = existing.Where(f => Paths.IsInside(directory, f.Path)).ToArray();
            foreach (var file in originals)
            {
                var info = new FileInfo(file.Path);
                plan.Items.Add(new PlanItem { File = file with { Size = info.Length, ModifiedTicks = info.LastWriteTimeUtc.Ticks, Hash = file.Size == info.Length && file.ModifiedTicks == info.LastWriteTimeUtc.Ticks ? file.Hash : null }, PreserveName = true, RelativeInEvent = Path.GetRelativePath(directory, file.Path) });
            }
            group.FileIds = group.FileIds.Concat(originals.Select(f => f.Id)).ToArray();
        }
    }
}
