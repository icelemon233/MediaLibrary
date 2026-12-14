namespace MediaLibrary.Core;

public sealed class OperationEngine(Catalog catalog)
{
    private readonly SemaphoreSlim mutation = new(1, 1);
    public async Task Execute(string id, int revision, IProgress<JobState>? progress, CancellationToken token)
    {
        if (!await mutation.WaitAsync(0, token)) throw new InvalidOperationException("已有文件操作正在执行。");
        try
        {
            var plan = catalog.Get<OrganizePlan>("plan", id) ?? throw new InvalidOperationException("找不到整理计划。");
            if (plan.Library != catalog.Library || revision != plan.Revision || plan.Status is not ("ready" or "partial" or "cancelled" or "interrupted")) throw new InvalidOperationException("预览已变化或不可执行，请重新确认。");
            var actionable = plan.Items.Where(i => i.Action is "copy" or "move" or "trash").ToArray();
            if (actionable.Length == 0)
            {
                if (plan.Items.All(i => i.Action == "pending")) throw new InvalidOperationException("没有可执行项目，请先确认分组和日期。");
                await VerifySkipped(plan, progress, token);
                plan.Status = plan.Items.Any(i => i.Action == "pending") ? "partial" : "complete"; catalog.Put("plan", id, plan); return;
            }
            var backup = Path.Combine(catalog.DataDirectory, "Backups"); Directory.CreateDirectory(backup); var backupPath = Path.Combine(backup, "before-" + plan.Id + ".db"); if (!File.Exists(backupPath)) catalog.Backup(backupPath);
            plan.Status = "running"; catalog.Put("plan", id, plan); int done = 0;
            var journalByFile = catalog.All<JournalEntry>("journal").Where(j => j.PlanId == id && j.State != "undone").GroupBy(j => j.FileId).ToDictionary(g => g.Key, g => g.OrderByDescending(j => j.CreatedAt).First());
            try
            {
                foreach (var asset in actionable.GroupBy(i => i.File.AssetId))
                {
                    token.ThrowIfCancellationRequested(); var committed = new List<JournalEntry>();
                    try
                    {
                        foreach (var item in asset)
                        {
                            var prior = journalByFile.GetValueOrDefault(item.File.Id);
                            if (prior?.State == "committed") { await Verify(prior.Destination, prior.Hash, token); done++; continue; }
                            var result = await Commit(plan, item, prior, progress, token); committed.Add(result); journalByFile[item.File.Id] = result; done++;
                            progress?.Report(new(id, plan.Mode, "running", "归档并校验", done, actionable.Length));
                        }
                        var duplicate = asset.FirstOrDefault(i => i.Action == "trash" && i.DuplicateOf != null);
                        if (duplicate != null && catalog.FindFile(duplicate.DuplicateOf!) is MediaFile keeper) catalog.AliasDuplicate(duplicate.File.AssetId, keeper.AssetId);
                    }
                    catch
                    {
                        foreach (var entry in committed.AsEnumerable().Reverse())
                        {
                            try { await UndoEntry(entry, CancellationToken.None); }
                            catch (Exception e) { entry.Error = "关联组恢复需要处理：" + e.Message; catalog.Put("journal", entry.Id, entry); }
                        }
                        throw;
                    }
                }
                await VerifySkipped(plan, progress, token);
                plan.Status = plan.Items.Any(i => i.Action == "pending") ? "partial" : "complete";
                if (actionable.Any(i => i.Action == "move")) CleanEmptySourceDirectories(plan);
            }
            catch (OperationCanceledException) { plan.Status = "cancelled"; throw; }
            catch { plan.Status = "partial"; throw; }
            finally { catalog.Put("plan", id, plan); }
        }
        finally { mutation.Release(); }
    }
    private async Task<JournalEntry> Commit(OrganizePlan plan, PlanItem item, JournalEntry? prior, IProgress<JobState>? progress, CancellationToken token)
    {
        var file = item.File; var destination = item.Destination ?? throw new InvalidOperationException("缺少目标路径。");
        Paths.RequireInside(item.Action == "copy" ? plan.Source : plan.Library, file.Path); Paths.RequireInside(plan.Library, destination);
        if (destination.Equals(file.Path, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("来源与目标相同。");
        var entry = prior ?? new JournalEntry { PlanId = plan.Id, FileId = file.Id, Source = file.Path, Destination = destination, Action = item.Action };
        if (item.Action == "trash") await VerifyKeeper(plan, item, token);
        var temp = destination + "." + entry.Id + ".partial";
        if (entry.State is "committing" or "committed" && File.Exists(destination))
        {
            await Verify(destination, entry.Hash, token);
            if (entry.Action != "copy" && File.Exists(entry.Source)) throw new IOException("来源和目标同时存在，请检查后恢复；两份文件均已保留。");
        }
        else
        {
            var source = new FileInfo(file.Path);
            if (!source.Exists || source.Length != file.Size || source.LastWriteTimeUtc.Ticks != file.ModifiedTicks) throw new IOException("预览后来源文件发生变化：" + file.Name);
            if (File.Exists(destination)) throw new IOException("目标已存在，未覆盖：" + Path.GetFileName(destination));
            entry.Hash = file.Hash ?? await Paths.Hash(file.Path, token);
            if (file.Hash != null) await Verify(file.Path, entry.Hash, token);
            entry.State = "prepared"; entry.Error = null; catalog.Put("journal", entry.Id, entry);
            var directory = Path.GetDirectoryName(destination)!;
            var created = catalog.Get<List<string>>("created-directories", plan.Id) ?? [];
            for(string? parent=directory; parent!=null && Paths.IsInside(plan.Library,parent) && !Directory.Exists(parent); parent=Path.GetDirectoryName(parent)) created.Add(parent);
            catalog.Put("created-directories",plan.Id,created.Distinct(StringComparer.OrdinalIgnoreCase).ToArray());
            Directory.CreateDirectory(directory); Paths.RejectLinks(plan.Library, destination);
            try
            {
                if (item.Action == "copy")
                {
                    if (File.Exists(temp)) { Paths.RequireInside(plan.Library, temp); File.Delete(temp); }
                    entry.State = "copying"; catalog.Put("journal", entry.Id, entry);
                    await using (var input = new FileStream(file.Path, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024, true))
                    await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1024 * 1024, FileOptions.Asynchronous | FileOptions.WriteThrough))
                    {
                        var buffer = new byte[1024 * 1024]; long copied = 0; int count;
                        while ((count = await input.ReadAsync(buffer, token)) > 0) { await output.WriteAsync(buffer.AsMemory(0, count), token); copied += count; progress?.Report(new(plan.Id, "copy", "running", "复制 " + file.Name, copied, file.Size, Unit: "bytes")); }
                        await output.FlushAsync(token); output.Flush(true);
                    }
                    await Verify(temp, entry.Hash, token);
                    var refreshed = new FileInfo(file.Path);
                    if (refreshed.Length != file.Size || refreshed.LastWriteTimeUtc.Ticks != file.ModifiedTicks) throw new IOException("复制期间来源发生变化，未提交目标。");
                    File.SetLastWriteTimeUtc(temp, new DateTime(file.ModifiedTicks, DateTimeKind.Utc));
                    entry.State = "committing"; catalog.Put("journal", entry.Id, entry); File.Move(temp, destination, false);
                }
                else
                {
                    if (!string.Equals(Path.GetPathRoot(file.Path), Path.GetPathRoot(destination), StringComparison.OrdinalIgnoreCase)) throw new IOException("迁移必须位于同一磁盘；跨盘请使用复制导入。");
                    token.ThrowIfCancellationRequested(); entry.State = "committing"; catalog.Put("journal", entry.Id, entry); File.Move(file.Path, destination, false);
                }
                await Verify(destination, entry.Hash, CancellationToken.None);
            }
            catch (Exception e)
            {
                entry.Error = e is OperationCanceledException ? "已暂停" : e.Message; catalog.Put("journal", entry.Id, entry);
                if (File.Exists(temp)) { Paths.RequireInside(plan.Library, temp); File.Delete(temp); }
                throw;
            }
        }
        var group = plan.Groups.FirstOrDefault(g => g.FileIds.Contains(file.Id));
        var currentRecord = catalog.FindFile(file.Id);
        var updated = file with { Path = destination, Hash = entry.Hash, Favorite = currentRecord?.Favorite ?? file.Favorite, Tags = currentRecord?.Tags ?? file.Tags, Trashed = item.Action == "trash", Missing = false, Event = group?.Category is "event" or "daily" ? Paths.Folder(group) : "", Collection = group?.Category is "screenshots" or "downloads" ? group.Category : file.Collection };
        catalog.SaveFiles([updated]); entry.State = "committed"; catalog.Put("journal", entry.Id, entry); return entry;
    }
    public async Task Undo(string planId, IProgress<JobState>? progress, CancellationToken token)
    {
        if (!await mutation.WaitAsync(0, token)) throw new InvalidOperationException("已有文件操作正在执行。");
        try
        {
            var entries = catalog.All<JournalEntry>("journal").Where(j => j.PlanId == planId && j.State is "committed" or "committing").OrderByDescending(j => j.CreatedAt).ToArray(); int done = 0;
            foreach (var entry in entries) { token.ThrowIfCancellationRequested(); await UndoEntry(entry, token); progress?.Report(new(planId, "undo", "running", "恢复原位置", ++done, entries.Length)); }
            foreach(var directory in (catalog.Get<string[]>("created-directories",planId) ?? []).OrderByDescending(p=>p.Length))
            {
                Paths.RequireInside(catalog.Library,directory);if(directory.Equals(catalog.DataDirectory,StringComparison.OrdinalIgnoreCase))continue;
                if(Directory.Exists(directory) && !Directory.EnumerateFileSystemEntries(directory).Any())Directory.Delete(directory,false);
            }
            var plan = catalog.Get<OrganizePlan>("plan", planId); if (plan != null) { plan.Status = "undone"; catalog.Put("plan", plan.Id, plan); }
        }
        finally { mutation.Release(); }
    }
    private async Task UndoEntry(JournalEntry entry, CancellationToken token)
    {
        Paths.RequireInside(catalog.Library, entry.Destination);
        var plan = catalog.Get<OrganizePlan>("plan", entry.PlanId) ?? throw new InvalidOperationException("恢复记录缺少原计划。");
        Paths.RequireInside(entry.Action == "copy" ? plan.Source : plan.Library, entry.Source);
        if (!File.Exists(entry.Destination))
        {
            if (entry.Action != "copy" && File.Exists(entry.Source)) { await Verify(entry.Source, entry.Hash, token); entry.State = "undone"; catalog.Put("journal", entry.Id, entry); return; }
            throw new IOException("目标文件已不在原位置，无法自动撤销。");
        }
        await Verify(entry.Destination, entry.Hash, token);
        if (entry.Action == "copy")
        {
            if (!File.Exists(entry.Source)) throw new IOException("来源文件已不存在，图库文件已保留，未执行撤销。");
            await Verify(entry.Source, entry.Hash, token); File.Delete(entry.Destination); catalog.Put("undone-import", entry.FileId, catalog.FindFile(entry.FileId)); catalog.RemoveFile(entry.FileId);
        }
        else
        {
            if (File.Exists(entry.Source)) throw new IOException("原位置已被占用，未覆盖任何文件。");
            Directory.CreateDirectory(Path.GetDirectoryName(entry.Source)!); Paths.RejectLinks(plan.Library, entry.Source); File.Move(entry.Destination, entry.Source, false);
            var original = plan.Items.First(i => i.File.Id == entry.FileId).File;
            var current = catalog.FindFile(entry.FileId) ?? original;
            catalog.SaveFiles([current with { Path = entry.Source, Trashed = false, Event = original.Event, Collection = original.Collection }]);
            if (!catalog.AssetFiles(original.AssetId).Any(f => f.Trashed)) catalog.Remove("alias", original.AssetId);
        }
        entry.State = "undone"; entry.Error = null; catalog.Put("journal", entry.Id, entry);
    }
    public async Task Restore(string fileId, CancellationToken token)
    {
        if (!await mutation.WaitAsync(0, token)) throw new InvalidOperationException("已有文件操作正在执行。");
        try
        {
            var file = catalog.FindFile(fileId) ?? throw new InvalidOperationException("找不到回收文件。"); var ids = catalog.AssetFiles(file.AssetId).Where(f => f.Trashed).Select(f => f.Id).ToHashSet();
            var entries = catalog.All<JournalEntry>("journal").Where(j => ids.Contains(j.FileId) && j.Action == "trash" && j.State == "committed").ToArray();
            if (entries.Length == 0) throw new InvalidOperationException("找不到回收记录。");
            foreach (var entry in entries) await UndoEntry(entry, token);
        }
        finally { mutation.Release(); }
    }
    public async Task Purge(string[] fileIds, string confirmation, CancellationToken token)
    {
        if (confirmation != "永久删除") throw new InvalidOperationException("需要明确确认永久删除。");
        if (!await mutation.WaitAsync(0, token)) throw new InvalidOperationException("已有文件操作正在执行。");
        try
        {
            foreach (var file in catalog.Files().Where(f => fileIds.Contains(f.Id)))
            {
                token.ThrowIfCancellationRequested(); if (!file.Trashed) throw new InvalidOperationException("只能清空回收区内的文件。");
                Paths.RequireInside(Path.Combine(catalog.Library, ".medialibrary", "Trash"), file.Path);
                var journal=catalog.All<JournalEntry>("journal").FirstOrDefault(j=>j.FileId==file.Id && j.Action=="trash" && j.State=="committed") ?? throw new InvalidOperationException("找不到回收记录，未删除文件。");
                var plan=catalog.Get<OrganizePlan>("plan",journal.PlanId) ?? throw new InvalidOperationException("找不到原始整理计划。");
                await VerifyKeeper(plan,plan.Items.First(i=>i.File.Id==file.Id),token);
                if (file.Hash == null) throw new InvalidOperationException("缺少校验信息。"); await Verify(file.Path, file.Hash, token);
                File.Delete(file.Path); catalog.Put("deleted", file.Id, file); catalog.RemoveFile(file.Id);
            }
        }
        finally { mutation.Release(); }
    }
    private static async Task Verify(string path, string hash, CancellationToken token)
    {
        if (string.IsNullOrEmpty(hash) || !File.Exists(path) || !string.Equals(await Paths.Hash(path, token), hash, StringComparison.Ordinal)) throw new IOException("文件校验未通过，已停止操作：" + Path.GetFileName(path));
    }
    private async Task VerifySkipped(OrganizePlan plan,IProgress<JobState>? progress,CancellationToken token)
    {
        var skipped=plan.Items.Where(i=>i.Action=="skip").ToArray();int done=0;
        foreach(var item in skipped){token.ThrowIfCancellationRequested();Paths.RequireInside(plan.Source,item.File.Path);await Verify(item.File.Path,item.File.Hash ?? "",token);await VerifyKeeper(plan,item,token);progress?.Report(new(plan.Id,"verify","running","复核重复文件",++done,skipped.Length));}
    }
    private async Task VerifyKeeper(OrganizePlan plan,PlanItem item,CancellationToken token)
    {
        if(item.DuplicateOf==null || item.File.Hash==null)throw new InvalidOperationException("重复项缺少有效校验记录。");
        var keeper=catalog.FindFile(item.DuplicateOf);
        if(keeper?.Trashed==true){var target=catalog.ResolveAsset(keeper.AssetId);keeper=catalog.AssetFiles(target).FirstOrDefault(f=>!f.Trashed && !f.Missing && f.Size==item.File.Size);}
        var planned=plan.Items.FirstOrDefault(i=>i.File.Id==item.DuplicateOf);
        var path=keeper?.Path ?? (planned?.Destination != null && File.Exists(planned.Destination)?planned.Destination:planned?.File.Path) ?? throw new IOException("保留件不再可用，未清理重复文件。");
        Paths.RequireInside(catalog.Library,path);await Verify(path,item.File.Hash,token);
    }
    private void CleanEmptySourceDirectories(OrganizePlan plan)
    {
        var destinations = plan.Items.Where(i => i.Destination != null).Select(i => Path.GetDirectoryName(i.Destination!)!).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var removed = catalog.Get<List<string>>("removed-directories", plan.Id) ?? [];
        foreach (var entry in catalog.All<JournalEntry>("journal").Where(j => j.PlanId == plan.Id && j.State == "committed" && j.Action != "copy"))
        {
            var directory = Path.GetDirectoryName(entry.Source);
            while (directory != null && Paths.IsInside(plan.Library, directory) && !Paths.IsInside(catalog.DataDirectory, directory) && !directory.Equals(catalog.DataDirectory, StringComparison.OrdinalIgnoreCase) && !destinations.Contains(directory))
            {
                Paths.RejectLinks(plan.Library, directory);
                if (!Directory.Exists(directory) || Directory.EnumerateFileSystemEntries(directory).Any()) break;
                try { Directory.Delete(directory, false); } catch (IOException) { break; } catch (UnauthorizedAccessException) { break; }
                removed.Add(directory); directory = Path.GetDirectoryName(directory);
            }
        }
        catalog.Put("removed-directories", plan.Id, removed.Distinct().ToArray());
    }
}
