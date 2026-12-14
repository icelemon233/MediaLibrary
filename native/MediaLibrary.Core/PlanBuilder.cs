using System.Globalization;
using System.Text.RegularExpressions;

namespace MediaLibrary.Core;

public sealed class PlanBuilder(Catalog catalog)
{
    public OrganizePlan Create(string mode, string source, List<MediaFile> scanned, List<string> errors)
    {
        if (mode is not ("import" or "migrate")) throw new InvalidOperationException("不支持的整理模式。");
        source = Paths.Canonical(source);
        if (mode == "migrate" && source != catalog.Library) throw new InvalidOperationException("迁移来源必须是当前图库。");
        if (mode == "import" && (source.Equals(catalog.Library, StringComparison.OrdinalIgnoreCase) || Paths.IsInside(catalog.Library, source) || Paths.IsInside(source, catalog.Library))) throw new InvalidOperationException("导入来源与图库不能互相包含。整理现有图库请使用迁移预览。");
        var known = catalog.Files().ToDictionary(f => f.Path, StringComparer.OrdinalIgnoreCase);
        foreach (var f in scanned) if (known.TryGetValue(f.Path, out var old)) { f.Id = old.Id; f.AssetId = old.AssetId; f.Favorite = old.Favorite; f.Tags = old.Tags; }
        var plan = new OrganizePlan { Mode = mode, Source = source, Library = catalog.Library, Errors = errors, Items = scanned.Select(f => new PlanItem { File = f }).ToList() };
        foreach (var group in scanned.GroupBy(f => f.AssetId).SelectMany(asset => { var primary = asset.OrderBy(f => f.Kind == "photo" ? 0 : f.Kind == "raw" ? 1 : f.Kind == "video" ? 2 : 3).First(); var key = GroupKey(primary, source); return asset.Select(file => (key, file)); }).GroupBy(item => item.key, item => item.file))
        {
            var rows = group.ToArray(); var dated = rows.Where(f => f.CapturedAt != null).Select(f => Paths.ParseCapture(f.CapturedAt)!.Value).Order().ToArray();
            var kind = rows[0].Collection;
            var named = rows.Select(f => f.Event).FirstOrDefault(n => !string.IsNullOrEmpty(n));
            var category = kind is "screenshots" or "downloads" ? kind : named != null && !Regex.IsMatch(named, @"^\d{4}-\d{2}_日常$") ? "event" : "daily";
            var name = named == null ? "日常" : Regex.Replace(named, @"^\d{4}-\d{2}-\d{2}(?:~[^_]+)?_|^\d{8}", "");
            plan.Groups.Add(new PlanGroup { Category = category, Name = name, Start = dated.Length == 0 ? "" : dated[0].ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), End = dated.Length == 0 ? "" : dated[^1].ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), Confirmed = false, FileIds = rows.Select(f => f.Id).ToArray() });
        }
        catalog.Put("plan", plan.Id, plan); return plan;
    }
    private static string GroupKey(MediaFile file, string source)
    {
        if (file.Collection != "library") return file.Collection + ":" + file.CapturedAt?[..7];
        if (!string.IsNullOrWhiteSpace(file.Event)) return "event:" + file.Event;
        // A meaningful source folder may be proposed as an event; a generic camera dump remains daily.
        var name = Path.GetFileName(source);
        if (!Regex.IsMatch(name, @"(?i)^(MediaLibrary|DCIM|Camera|Source|Import|Test|Downloads|Inbox|[0-9]+.*|\d+MEDIA)$") && file.CapturedAt != null)
        {
            file.Event = name;
            return "event:" + name + ":" + file.CapturedAt[..7];
        }
        return "daily:" + (file.CapturedAt?[..7] ?? "unknown");
    }
    public async Task<OrganizePlan> Prepare(string id, List<PlanGroup> groups, IProgress<JobState>? progress, CancellationToken token)
    {
        var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到整理计划。");
        if (plan.Status is "running" or "complete" or "partial" or "cancelled") throw new InvalidOperationException("已执行的计划不能修改，请恢复或新建计划。");
        EventFolders.RemoveExpandedItems(plan, groups);
        var allowed = plan.Items.Select(i => i.File.Id).ToHashSet();
        var assigned = new HashSet<string>();
        foreach (var group in groups)
        {
            if (group.FileIds.Any(fileId => !allowed.Contains(fileId) || !assigned.Add(fileId))) throw new InvalidOperationException("分组包含未知或重复的文件。");
            if (group.Confirmed) _ = Paths.Folder(group);
            if (group.Confirmed && group.Category != "event" && plan.Items.Where(i => group.FileIds.Contains(i.File.Id) && i.File.CapturedAt != null).Any(i => i.File.CapturedAt![..7] != group.Start[..7])) throw new InvalidOperationException("月度目录不能包含其他月份，请拆分分组或改为事件。");
        }
        if (assigned.Count != allowed.Count) throw new InvalidOperationException("分组不能遗漏文件，暂不处理的文件请保留为未确认分组。");
        var existing = catalog.Files().Where(f => !f.Trashed && !f.Missing && File.Exists(f.Path)).ToList();
        plan.Groups = groups; EventFolders.Expand(plan, existing); plan.Status = "preparing"; catalog.Put("plan", id, plan);
        var byPath = existing.ToDictionary(f => f.Path, StringComparer.OrdinalIgnoreCase);
        foreach (var item in plan.Items)
        {
            item.Action = "pending"; item.Destination = null; item.DuplicateOf = null; item.Reason = null;
            if (byPath.TryGetValue(item.File.Path, out var old)) { item.File.Id = old.Id; item.File.AssetId = old.AssetId; item.File.Hash = old.Size == item.File.Size && old.ModifiedTicks == item.File.ModifiedTicks ? old.Hash : null; }
        }
        // The scan preserves catalog IDs before grouping, so group references remain stable.
        var all = existing.Concat(plan.Items.Select(i => i.File)).GroupBy(f => f.Path, StringComparer.OrdinalIgnoreCase).Select(g => g.Last()).ToArray();
        var duplicates = new Dictionary<string, MediaFile>(StringComparer.OrdinalIgnoreCase);
        var partialGroups = new HashSet<string>();
        var assetSizes = all.GroupBy(f => f.AssetId).ToDictionary(g => g.Key, g => g.Count());
        var candidates = all.GroupBy(f => f.Size).Where(g => g.Count() > 1).ToArray(); int done = 0;
        var planPaths = plan.Items.Select(i => i.File.Path).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var sameSize in candidates)
        {
            if (!sameSize.Any(f => planPaths.Contains(f.Path))) continue;
            token.ThrowIfCancellationRequested();
            var hashed = new List<MediaFile>();
            foreach (var file in sameSize)
            {
                token.ThrowIfCancellationRequested();
                var info = new FileInfo(file.Path);
                if (!info.Exists || info.Length != file.Size || info.LastWriteTimeUtc.Ticks != file.ModifiedTicks) throw new IOException("扫描后文件发生变化，请重新扫描：" + file.Name);
                file.Hash ??= await Paths.Hash(file.Path, token);
                hashed.Add(file);
                progress?.Report(new("", "prepare", "running", "校验重复候选", ++done, candidates.Sum(g => g.Count())));
            }
            foreach (var duplicateSet in hashed.GroupBy(f => f.Hash).Where(g => g.Count() > 1))
            {
                var preferred = duplicateSet.FirstOrDefault(f => plan.PreferredDuplicates.GetValueOrDefault(f.Hash!) == f.Id);
                var keep = duplicateSet.OrderBy(f => plan.Mode == "import" && byPath.ContainsKey(f.Path) ? 0 : 1).ThenBy(f => f.Id == preferred?.Id ? 0 : 1).ThenByDescending(f => assetSizes[f.AssetId]).ThenBy(f => f.Path.Contains("Unsorted", StringComparison.OrdinalIgnoreCase) ? 1 : 0).ThenBy(f => f.Path, StringComparer.OrdinalIgnoreCase).First();
                foreach (var file in duplicateSet.Where(f => f.Path != keep.Path)) duplicates[file.Path] = keep;
            }
        }
        catalog.CacheHashes(all.Where(f => byPath.ContainsKey(f.Path) && f.Hash != null));
        // A matching JPEG or preview does not make its RAW/video companions redundant.
        foreach (var asset in plan.Items.GroupBy(i => i.File.AssetId))
        {
            var members = asset.ToArray();
            if (plan.Mode == "import")
            {
                if (members.Any(i => duplicates.ContainsKey(i.File.Path)) && members.Any(i => !duplicates.ContainsKey(i.File.Path)) && members.Any(i => duplicates.GetValueOrDefault(i.File.Path)?.AssetId is string id && id != asset.Key)) partialGroups.Add(asset.Key);
                continue;
            }
            if (members.Length > 1 && (members.Any(i => !duplicates.ContainsKey(i.File.Path)) || members.Select(i => duplicates.GetValueOrDefault(i.File.Path)?.AssetId).Distinct().Count() != 1))
                foreach (var member in members) if (duplicates.GetValueOrDefault(member.File.Path)?.AssetId != asset.Key) duplicates.Remove(member.File.Path);
        }
        var reserved = catalog.Files().Concat(all).Select(f => Paths.Canonical(f.Path)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var groupMap = groups.SelectMany(g => g.FileIds.Select(fileId => (fileId, g))).ToDictionary(x => x.fileId, x => x.g);
        foreach (var item in plan.Items.Where(i => i.PreserveName))
        {
            var group = groupMap[item.File.Id]; var directory = Path.Combine(plan.Library, Paths.Folder(group));
            var destination = Path.Combine(directory, item.RelativeInEvent ?? item.File.Name); Paths.RequireInside(directory, destination);
            if (reserved.Contains(Paths.Canonical(destination)) && !destination.Equals(item.File.Path, StringComparison.OrdinalIgnoreCase)) { item.Reason = "已有事件的目标位置存在同名文件，请先处理冲突"; continue; }
            item.Destination = destination; item.Action = destination.Equals(item.File.Path, StringComparison.OrdinalIgnoreCase) ? "keep" : "move"; item.Reason = item.Action == "move" ? "更新已有事件的目录范围，保留文件名" : null; reserved.Add(Paths.Canonical(destination));
        }
        foreach (var asset in plan.Items.GroupBy(i => i.File.AssetId))
        {
            token.ThrowIfCancellationRequested(); var items = asset.Where(i => !i.PreserveName).ToArray(); if(items.Length == 0) continue; var first = items.OrderBy(i => i.File.Kind == "photo" ? 0 : i.File.Kind == "raw" ? 1 : i.File.Kind == "video" ? 2 : 3).First();
            if (!groupMap.TryGetValue(first.File.Id, out var group) || !group.Confirmed) { foreach (var i in items) i.Reason = "分组尚未确认"; continue; }
            var folder = Path.Combine(plan.Library, Paths.Folder(group));
            if (partialGroups.Contains(asset.Key)) { foreach(var item in items) item.Reason="关联组部分重复；可解除新文件关联后分别归档，再在图库中关联版本"; continue; }
            foreach (var i in items)
            {
                if (!groupMap.TryGetValue(i.File.Id, out var ownGroup) || ownGroup.Id != group.Id) throw new InvalidOperationException("关联文件不能拆到不同分组，请按整组调整。");
                if (i.File.NeedsReview) { i.Reason = i.File.ReviewReason; }
            }
            if (items.Any(i => i.File.NeedsReview)) continue;
            var time = Paths.ParseCapture(first.File.CapturedAt) ?? throw new InvalidOperationException("拍摄日期尚未确认。");
            var stem = time.ToString("yyyyMMdd_HHmmss") + "_" + Paths.Device(first.File.Camera);
            int sequence = 1;
            while (true)
            {
                var proposed = items.Select(i => Path.Combine(folder, stem + "_" + sequence.ToString("D3") + i.File.Extension)).ToArray();
                // Multiple versions with the same extension are allocated separately below.
                if (proposed.Select((p, n) => !reserved.Contains(Paths.Canonical(p)) || p.Equals(items[n].File.Path, StringComparison.OrdinalIgnoreCase)).All(x => x)) break;
                if (++sequence > 999999) throw new IOException("无法分配唯一文件名。");
            }
            var usedExtensions = new HashSet<string>();
            foreach (var item in items)
            {
                if (duplicates.TryGetValue(item.File.Path, out var keep))
                {
                    item.DuplicateOf = keep.Id; item.Action = plan.Mode == "import" ? "skip" : "trash";
                    item.Destination = plan.Mode == "import" ? keep.Path : Path.Combine(catalog.Library, ".medialibrary", "Trash", plan.Id, item.File.Id + "_" + item.File.Name);
                    continue;
                }
                int number = sequence;
                string dest;
                do { dest = Path.Combine(folder, stem + "_" + number.ToString("D3") + item.File.Extension); number++; }
                while ((!usedExtensions.Add(item.File.Extension) || reserved.Contains(Paths.Canonical(dest))) && !dest.Equals(item.File.Path, StringComparison.OrdinalIgnoreCase) && (File.Exists(dest) || reserved.Contains(Paths.Canonical(dest))));
                reserved.Add(Paths.Canonical(dest)); item.Destination = dest;
                item.Action = dest.Equals(item.File.Path, StringComparison.OrdinalIgnoreCase) ? "keep" : plan.Mode == "migrate" ? "move" : "copy";
            }
        }
        if (plan.Mode == "import") foreach (var item in plan.Items.Where(i => i.Action == "pending"))
        {
            if (!item.PreserveName && !item.File.AssociationNeedsReview && duplicates.TryGetValue(item.File.Path, out var keeper))
            {
                var target = plan.Items.FirstOrDefault(i => i.File.Id == keeper.Id);
                if (byPath.ContainsKey(keeper.Path) || target?.Action is "copy" or "keep") { item.Action = "skip"; item.DuplicateOf = keeper.Id; item.Destination = target?.Destination ?? keeper.Path; item.Reason = "内容完全相同，来源文件保留"; }
            }
        }
        foreach (var group in plan.Groups.Where(g => !string.IsNullOrEmpty(g.ExistingFolder)))
        {
            var ids = group.FileIds.ToHashSet(); var items = plan.Items.Where(i => ids.Contains(i.File.Id)).ToArray();
            if (items.Any(i => i.PreserveName && i.Action == "pending")) foreach(var item in items.Where(i=>i.Action is "copy" or "move")) { item.Action="pending"; item.Reason="已有事件目录有冲突，这个事件暂不执行"; }
        }
        if (plan.Mode == "import") foreach (var skipped in plan.Items.Where(i => i.Action == "skip"))
        {
            var keeper = plan.Items.FirstOrDefault(i => i.File.Id == skipped.DuplicateOf);
            if (keeper?.Action == "pending") { skipped.Action = "pending"; skipped.Reason = "保留件尚未确认归档"; skipped.Destination = null; }
        }
        plan.Status = "ready"; plan.Revision++; catalog.Put("plan", plan.Id, plan); return plan;
    }
    public void ConfirmDate(string id, string[] fileIds, string date, string basis = "manual")
    {
        var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到计划。");
        if (plan.Status is not ("draft" or "ready" or "preparing")) throw new InvalidOperationException("无法修改已经执行的计划。");
        if (basis is not ("manual" or "metadata" or "filename")) throw new InvalidOperationException("未知时间依据。");
        var parsed = basis == "manual" ? DateTime.ParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture) : DateTime.MinValue;
        var assets = plan.Items.Where(i => fileIds.Contains(i.File.Id)).Select(i => i.File.AssetId).ToHashSet();
        foreach (var item in plan.Items.Where(i => assets.Contains(i.File.AssetId) && !i.PreserveName))
        {
            item.File.CapturedAt = basis switch { "metadata" => item.File.MetadataTime ?? throw new InvalidOperationException("所选文件没有可靠的元数据时间。"), "filename" => item.File.FilenameTime ?? Paths.DateFromName(item.File.Name)?.ToString("yyyy-MM-ddTHH:mm:ss") ?? throw new InvalidOperationException("所选文件名没有完整拍摄时间。"), _ => parsed.ToString("yyyy-MM-dd") + (item.File.CapturedAt?.Length >= 19 ? item.File.CapturedAt[10..] : "T00:00:00") }; item.File.DateSource = basis == "manual" ? "user-date" : "user-" + basis;
            if (!item.File.AssociationNeedsReview && (item.File.Kind != "attachment" || item.File.Role == "companion")) { item.File.NeedsReview = false; item.File.ReviewReason = null; }
        }
        foreach (var group in plan.Groups.Where(g => g.FileIds.Any(fileIds.Contains)))
        {
            var dates = plan.Items.Where(i => group.FileIds.Contains(i.File.Id) && i.File.CapturedAt != null).Select(i => i.File.CapturedAt!).Order().ToArray();
            if (dates.Length > 0) { group.Start = dates[0][..10]; group.End = dates[^1][..10]; }
        }
        plan.Status = "draft"; plan.Revision++; catalog.Put("plan", plan.Id, plan);
    }
    public void SaveGroups(string id, List<PlanGroup> groups)
    {
        var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到计划。");
        if (plan.Status is not ("draft" or "ready" or "preparing")) throw new InvalidOperationException("已执行的计划不能修改。");
        var expected = plan.Items.Select(i => i.File.Id).ToHashSet(); var actual = groups.SelectMany(g => g.FileIds).ToArray();
        if (actual.Length != expected.Count || actual.Distinct().Count() != actual.Length || actual.Any(f => !expected.Contains(f)) || groups.Select(g => g.Id).Distinct().Count() != groups.Count) throw new InvalidOperationException("分组中存在重复、遗漏或未知文件。");
        plan.Groups = groups; plan.Status = "draft"; plan.Revision++; catalog.Put("plan", id, plan);
    }
    public void PreferDuplicate(string id, string fileId)
    {
        var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到计划。");
        if (plan.Status is not ("draft" or "ready")) throw new InvalidOperationException("已执行的计划不能调整保留件。");
        var file = plan.Items.First(i => i.File.Id == fileId).File;
        if (file.Hash == null) throw new InvalidOperationException("请先生成重复校验预览。");
        foreach (var member in plan.Items.Where(i => i.File.AssetId == file.AssetId && i.File.Hash != null)) plan.PreferredDuplicates[member.File.Hash!] = member.File.Id;
        plan.Status = "draft"; plan.Revision++; catalog.Put("plan", id, plan);
    }
    public void Detach(string id, string[] fileIds)
    {
        var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到计划。");
        if (plan.Status is not ("draft" or "ready")) throw new InvalidOperationException("已执行的计划不能调整关联。");
        foreach(var item in plan.Items.Where(i=>fileIds.Contains(i.File.Id) && !i.PreserveName)) item.File.AssetId=Guid.NewGuid().ToString("N");
        MetadataScanner.UpdateCompanions(plan.Items.Select(i=>i.File));plan.Status="draft";plan.Revision++;catalog.Put("plan",id,plan);
    }
    public void MoveItems(string id, string[] fileIds, string? target)
    {
        var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到计划。");
        var assets = plan.Items.Where(i => fileIds.Contains(i.File.Id)).Select(i => i.File.AssetId).ToHashSet();
        var moving = plan.Items.Where(i => assets.Contains(i.File.AssetId)).Select(i => i.File.Id).ToHashSet(); if (moving.Count == 0) throw new InvalidOperationException("请先选择照片。");
        PlanGroup destination;
        if (target == null)
        {
            var original = plan.Groups.First(g => g.FileIds.Any(moving.Contains)); var dates = plan.Items.Where(i => moving.Contains(i.File.Id)).Select(i => i.File.CapturedAt).Where(d => d != null).Order().ToArray();
            destination = new PlanGroup { Name = original.Name, Category = original.Category, Start = dates.FirstOrDefault()?[..10] ?? original.Start, End = dates.LastOrDefault()?[..10] ?? original.End }; plan.Groups.Add(destination);
        }
        else destination = plan.Groups.FirstOrDefault(g => g.Id == target) ?? throw new InvalidOperationException("目标分组不存在。");
        foreach (var g in plan.Groups) g.FileIds = g.FileIds.Where(f => !moving.Contains(f)).ToArray();
        destination.FileIds = destination.FileIds.Concat(moving).Distinct().ToArray(); destination.Confirmed = false; plan.Groups.RemoveAll(g => g.FileIds.Length == 0); SaveGroups(id, plan.Groups);
    }
}
