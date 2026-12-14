using MediaLibrary.Core;
using Xunit;

namespace MediaLibrary.Tests;

public sealed class FileWorkflowTests : IDisposable
{
    private readonly string root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../.runtime/tests", Guid.NewGuid().ToString("N")));
    private readonly Catalog catalog;
    private readonly string source;
    public FileWorkflowTests() { source = Path.Combine(root, "Source"); Directory.CreateDirectory(source); Directory.CreateDirectory(Path.Combine(root, "Library")); catalog = new(Path.Combine(root, "Library")); }
    private MediaFile FileAt(string name, string body, string? asset = null)
    {
        var path = Path.Combine(source, name); File.WriteAllText(path, body); var info = new FileInfo(path);
        return new MediaFile { Path = path, OriginalPath = path, Size = info.Length, ModifiedTicks = info.LastWriteTimeUtc.Ticks, AssetId = asset ?? Guid.NewGuid().ToString("N"), CapturedAt = "2026-10-01T12:00:00", Camera = "X-T5", Kind = MetadataScanner.Kind(info.Extension), DateSource = "metadata" };
    }
    private async Task<OrganizePlan> Prepare(params MediaFile[] files)
    {
        var builder = new PlanBuilder(catalog); var p = builder.Create("import", source, files.ToList(), []); foreach (var g in p.Groups) g.Confirmed = true; return await builder.Prepare(p.Id, p.Groups, null, default);
    }
    [Fact] public async Task CopyPreservesSourceAndCanBeUndone()
    {
        var input = FileAt("photo.jpg", "original bytes"); var plan = await Prepare(input); var engine = new OperationEngine(catalog);
        await engine.Execute(plan.Id, plan.Revision, null, default);
        Assert.Equal("original bytes", File.ReadAllText(input.Path)); Assert.Equal(await Paths.Hash(input.Path), await Paths.Hash(plan.Items[0].Destination!));
        Assert.Single(catalog.Query(new()).Items);
        await engine.Undo(plan.Id, null, default); Assert.True(File.Exists(input.Path)); Assert.False(File.Exists(plan.Items[0].Destination)); Assert.Empty(catalog.Files());
    }
    [Fact] public async Task SameSecondUsesSequenceWithoutChangingCaptureTime()
    {
        var first = FileAt("a.jpg", "a"); var second = FileAt("b.jpg", "bb"); var plan = await Prepare(first, second);
        Assert.EndsWith("20261001_120000_X-T5_001.jpg", plan.Items[0].Destination); Assert.EndsWith("20261001_120000_X-T5_002.jpg", plan.Items[1].Destination);
        Assert.Equal(first.CapturedAt, second.CapturedAt);
    }
    [Fact] public async Task RawJpegMoveAsOneGroupAndRollBackOnMemberFailure()
    {
        var first = FileAt("a.jpg", "jpeg bytes", "asset"); var second = FileAt("a.raf", "raw bytes", "asset"); var plan = await Prepare(first, second);
        File.AppendAllText(second.Path, "modified");
        await Assert.ThrowsAsync<IOException>(() => new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default));
        Assert.All(plan.Items, item => Assert.False(File.Exists(item.Destination))); Assert.True(File.Exists(first.Path)); Assert.True(File.Exists(second.Path));
    }
    [Fact] public async Task ExistingDestinationIsNeverOverwritten()
    {
        var plan = await Prepare(FileAt("a.jpg", "original")); var dest = plan.Items[0].Destination!; Directory.CreateDirectory(Path.GetDirectoryName(dest)!); File.WriteAllText(dest, "another person's file");
        await Assert.ThrowsAsync<IOException>(() => new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default)); Assert.Equal("another person's file", File.ReadAllText(dest));
    }
    [Fact] public async Task UndoRefusesChangedDestination()
    {
        var plan = await Prepare(FileAt("a.jpg", "original")); var engine = new OperationEngine(catalog); await engine.Execute(plan.Id, plan.Revision, null, default); File.WriteAllText(plan.Items[0].Destination!, "edited after import");
        await Assert.ThrowsAsync<IOException>(() => engine.Undo(plan.Id, null, default)); Assert.Equal("edited after import", File.ReadAllText(plan.Items[0].Destination!));
    }
    [Fact] public async Task UndoPreservesOnlyRemainingCopyWhenSourceWasRemoved()
    {
        var file = FileAt("a.jpg", "sole surviving photo"); var plan = await Prepare(file); var engine = new OperationEngine(catalog); await engine.Execute(plan.Id, plan.Revision, null, default); File.Delete(file.Path);
        await Assert.ThrowsAsync<IOException>(() => engine.Undo(plan.Id, null, default)); Assert.True(File.Exists(plan.Items[0].Destination));
    }
    [Fact] public async Task EqualSizeDoesNotMeanDuplicate()
    {
        var plan = await Prepare(FileAt("a.jpg", "123456"), FileAt("b.jpg", "654321")); Assert.All(plan.Items, i => Assert.Equal("copy", i.Action));
    }
    [Fact] public async Task IdenticalBytesAreImportedOnce()
    {
        var plan = await Prepare(FileAt("a.jpg", "identical"), FileAt("b.jpg", "identical")); Assert.Single(plan.Items, i => i.Action == "copy"); Assert.Single(plan.Items, i => i.Action == "skip");
        await new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default); Assert.Single(catalog.Files());
    }
    [Fact] public async Task StalePreviewCannotExecute()
    {
        var plan = await Prepare(FileAt("a.jpg", "original")); await Assert.ThrowsAsync<InvalidOperationException>(() => new OperationEngine(catalog).Execute(plan.Id, plan.Revision - 1, null, default)); Assert.True(File.Exists(plan.Items[0].File.Path));
    }
    [Fact] public async Task UnknownDatesRemainPending()
    {
        var file = FileAt("a.jpg", "unknown"); file.NeedsReview = true; file.ReviewReason = "date conflict"; var plan = await Prepare(file); Assert.Equal("pending", plan.Items[0].Action);
    }
    [Fact] public void LivePhotoPairsByIdentifierDespiteDifferentNames()
    {
        var a = FileAt("20190727_191900_iPad_001.mov", "movie"); var b = FileAt("20190727_191900_iPad_002.jpg", "photo"); a.ContentId = b.ContentId = "same-asset";
        MetadataScanner.Associate([a, b]); Assert.Equal(a.AssetId, b.AssetId);
    }
    [Fact] public void TraversalAndReservedNamesAreHandled()
    {
        Assert.Throws<InvalidOperationException>(() => Paths.RequireInside(root, Path.Combine(root, "..", "escape"))); Assert.Equal("_CON", Paths.SafeName("CON"));
        Assert.Equal("2026-12-30~2027-01-02_旅行", Paths.Folder(new PlanGroup { Start = "2026-12-30", End = "2027-01-02", Name = "旅行", Category = "event" }));
    }
    [Fact] public async Task MigrationAndUndoRestoreOriginalHierarchy()
    {
        var original = FileAt("original.jpg", "migration original"); var path = Path.Combine(catalog.Library, "2026", "2026-10-01_旅行", "Originals", "Camera", "original.jpg"); Directory.CreateDirectory(Path.GetDirectoryName(path)!); File.Move(original.Path, path);
        var file = original with { Path = path, OriginalPath = path, Event = "2026-10-01_旅行" }; catalog.SaveFiles([file]);
        var builder = new PlanBuilder(catalog); var plan = builder.Create("migrate", catalog.Library, [file], []); plan.Groups.ForEach(g => g.Confirmed = true); plan = await builder.Prepare(plan.Id, plan.Groups, null, default);
        var engine = new OperationEngine(catalog); await engine.Execute(plan.Id, plan.Revision, null, default); Assert.False(File.Exists(path)); Assert.True(File.Exists(plan.Items[0].Destination)); Assert.False(Directory.Exists(Path.Combine(catalog.Library, "2026")));
        await engine.Undo(plan.Id, null, default); Assert.Equal("migration original", File.ReadAllText(path)); Assert.Equal(file.Id, Assert.Single(catalog.Files()).Id);
    }
    [Fact] public async Task CommittingJournalCanRecoverAfterRestart()
    {
        var file = FileAt("a.jpg", "durable checkpoint"); var plan = await Prepare(file); var dest = plan.Items[0].Destination!; Directory.CreateDirectory(Path.GetDirectoryName(dest)!); File.Copy(file.Path, dest);
        catalog.Put("journal", "checkpoint", new JournalEntry { Id = "checkpoint", PlanId = plan.Id, FileId = file.Id, Source = file.Path, Destination = dest, Action = "copy", State = "committing", Hash = await Paths.Hash(file.Path) });
        plan.Status = "interrupted"; catalog.Put("plan", plan.Id, plan); await new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default);
        Assert.Equal("complete", catalog.Get<OrganizePlan>("plan", plan.Id)!.Status); Assert.Single(catalog.Files()); Assert.True(File.Exists(file.Path));
    }
    [Fact] public async Task SecondImportSkipsAlreadyArchivedContent()
    {
        var file = FileAt("a.jpg", "same content"); var plan = await Prepare(file); var engine = new OperationEngine(catalog); await engine.Execute(plan.Id, plan.Revision, null, default);
        var second = await Prepare(file with { Id = Guid.NewGuid().ToString("N"), AssetId = Guid.NewGuid().ToString("N") }); Assert.Equal("skip", second.Items[0].Action);
        await engine.Execute(second.Id, second.Revision, null, default); Assert.Equal("complete", catalog.Get<OrganizePlan>("plan", second.Id)!.Status); Assert.Single(catalog.Files());
    }
    [Fact] public async Task PartiallyMatchingRawPairsRemainIntact()
    {
        var plan = await Prepare(FileAt("a.jpg", "same jpg", "a"), FileAt("a.raf", "raw first", "a"), FileAt("b.jpg", "same jpg", "b"), FileAt("b.raf", "raw other", "b"));
        Assert.Contains(plan.Items, item=>item.Action=="pending"); Assert.Contains(plan.Items,item=>item.Action=="skip");
    }
    [Fact] public async Task BackupCanFollowLibraryToAnotherFolder()
    {
        var plan = await Prepare(FileAt("a.jpg", "portable library")); await new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default); var file = Assert.Single(catalog.Files()); catalog.EditAsset(file.AssetId, true, ["saved tag"]); catalog.Put("album", "album", new Album("album", "收藏夹", [file.AssetId]));
        var relocated = Path.Combine(root, "Relocated"); var relative = Path.GetRelativePath(catalog.Library, file.Path); Directory.CreateDirectory(Path.Combine(relocated, Path.GetDirectoryName(relative)!)); File.Copy(file.Path, Path.Combine(relocated, relative)); Directory.CreateDirectory(Path.Combine(relocated, ".medialibrary")); catalog.Backup(Path.Combine(relocated, ".medialibrary", "catalog.db"));
        using var reopened = new Catalog(relocated); var asset = Assert.Single(reopened.Query(new(AlbumId: "album")).Items); Assert.Equal(file.AssetId, asset.Id); Assert.True(asset.Favorite); Assert.Contains("saved tag", asset.Tags); Assert.StartsWith(relocated, asset.Files[0].Path);
    }
    [Fact] public async Task RescanRetainsConfirmedDateAndUserSelections()
    {
        var plan = await Prepare(FileAt("a.jpg", "saved preferences")); await new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default); var current = Assert.Single(catalog.Files()); current.CapturedAt = "2025-04-01T12:00:00"; current.DateSource = "user-date"; current.Favorite = true; current.Tags = ["trip"]; catalog.SaveFiles([current]);
        catalog.SaveScan([current with { Id = Guid.NewGuid().ToString("N"), AssetId = Guid.NewGuid().ToString("N"), CapturedAt = "2026-10-01T12:00:00", DateSource = "metadata", Favorite = false, Tags = [] }]);
        var rescanned = Assert.Single(catalog.Files()); Assert.Equal(current.Id, rescanned.Id); Assert.Equal("2025-04-01T12:00:00", rescanned.CapturedAt); Assert.True(rescanned.Favorite); Assert.Contains("trip", rescanned.Tags);
    }
    [Fact] public async Task ExternalRenameRetainsStableIdentity()
    {
        var plan = await Prepare(FileAt("a.jpg", "renamed outside application")); await new OperationEngine(catalog).Execute(plan.Id, plan.Revision, null, default); var file = Assert.Single(catalog.Files()); catalog.EditAsset(file.AssetId, true, ["keep"]);
        var renamed = Path.Combine(catalog.Library, "renamed.jpg"); File.Move(file.Path, renamed); var scanned = new List<MediaFile> { file with { Id = Guid.NewGuid().ToString("N"), AssetId = Guid.NewGuid().ToString("N"), Path = renamed, Hash = null, Favorite = false, Tags = [] } };
        await catalog.ReconcileMovedFiles(scanned, default); catalog.SaveScan(scanned); var actual = Assert.Single(catalog.Files()); Assert.Equal(file.Id, actual.Id); Assert.Equal(renamed, actual.Path); Assert.True(actual.Favorite); Assert.Contains("keep", actual.Tags); Assert.False(actual.Missing);
    }
    [Fact] public async Task DuplicateCleanupRetainsAlbumAndFavoriteRelations()
    {
        var first = FileAt("a.jpg", "duplicate selection"); var second = FileAt("b.jpg", "duplicate selection");
        var a = Path.Combine(catalog.Library, "2026-10-01_旅行", "a.jpg"); var b = Path.Combine(catalog.Library, "Unsorted", "b.jpg"); Directory.CreateDirectory(Path.GetDirectoryName(a)!); Directory.CreateDirectory(Path.GetDirectoryName(b)!); File.Move(first.Path, a); File.Move(second.Path, b);
        first = first with { Path = a, OriginalPath = a, Event = "2026-10-01_旅行" }; second = second with { Path = b, OriginalPath = b, Event = "2026-10-01_旅行", Favorite = true, Tags = ["选片"] }; catalog.SaveFiles([first, second]); catalog.Put("album", "selection", new Album("selection", "精选", [second.AssetId]));
        var builder = new PlanBuilder(catalog); var plan = builder.Create("migrate", catalog.Library, [first, second], []); plan.Groups.ForEach(g => g.Confirmed = true); plan = await builder.Prepare(plan.Id, plan.Groups, null, default);
        var engine = new OperationEngine(catalog); await engine.Execute(plan.Id, plan.Revision, null, default); var asset = Assert.Single(catalog.Query(new(AlbumId: "selection")).Items); Assert.True(asset.Favorite); Assert.Contains("选片", asset.Tags);
        await engine.Restore(second.Id, default); Assert.True(File.Exists(b)); Assert.Single(catalog.Query(new(AlbumId: "selection")).Items);
    }
    [Fact] public void MetadataRestoreKeepsCurrentFileLocations()
    {
        var library = Path.Combine(root, "RestoreLibrary"); Directory.CreateDirectory(library); var data = Path.Combine(root, "RestoreProfile");
        using var service = new ApplicationService(data, library, "unneeded-exiftool", "unneeded-ffmpeg", false); var oldPath = Path.Combine(library, "before.jpg"); File.WriteAllText(oldPath, "same original"); var info = new FileInfo(oldPath);
        var file = new MediaFile { Path = oldPath, OriginalPath = oldPath, AssetId = "asset", Size = info.Length, ModifiedTicks = info.LastWriteTimeUtc.Ticks, Favorite = true, Tags = ["backup"] }; service.Catalog!.SaveFiles([file]); var backup = Path.Combine(root, "backup.db"); service.ExportBackup(backup);
        var newPath = Path.Combine(library, "after.jpg"); File.Move(oldPath, newPath); service.Catalog.SaveFiles([file with { Path = newPath, Favorite = false, Tags = [] }]); service.RestoreBackup(backup);
        var restored = Assert.Single(service.Catalog!.Files()); Assert.Equal(newPath, restored.Path); Assert.True(restored.Favorite); Assert.Contains("backup", restored.Tags); Assert.True(File.Exists(newPath));
    }
    [Fact] public void DjiMiscCompanionsJoinTheOriginalDcimVideo()
    {
        var video = new MediaFile { Path = Path.Combine(root, "card", "DCIM", "DJI_001", "DJI_20261001120000_0001_D.MP4"), Kind = "video", CapturedAt = "2026-10-01T12:00:00", Camera = "OsmoAction4", ContentId = "video-identity" };
        var thm = new MediaFile { Path = Path.Combine(root, "card", "MISC", "THM", "DJI_001", "DJI_20261001120000_0001_D.THM"), Kind = "attachment", Role = "companion" };
        var scr = thm with { Id = Guid.NewGuid().ToString("N"), Path = Path.ChangeExtension(thm.Path, ".SCR") };
        var lrf = thm with { Id = Guid.NewGuid().ToString("N"), Path = Path.ChangeExtension(video.Path, ".LRF") };
        MetadataScanner.Associate([video, thm, scr, lrf]); Assert.Equal(video.AssetId, thm.AssetId); Assert.Equal(video.AssetId, scr.AssetId); Assert.Equal(video.AssetId, lrf.AssetId); Assert.Equal(video.CapturedAt, thm.CapturedAt); Assert.Equal(video.Camera, scr.Camera);
    }
    [Fact] public async Task AppendingToAnEventPreviewsAndRestoresItsDirectoryRange()
    {
        var oldFolder = "2026-10-01_旅行"; var oldPath = Path.Combine(catalog.Library, oldFolder, "20261001_120000_X-T5_001.jpg"); Directory.CreateDirectory(Path.GetDirectoryName(oldPath)!); File.WriteAllText(oldPath, "existing event photograph"); var info = new FileInfo(oldPath);
        var original = new MediaFile { Path = oldPath, OriginalPath = oldPath, AssetId = Guid.NewGuid().ToString("N"), Size = info.Length, ModifiedTicks = info.LastWriteTimeUtc.Ticks, CapturedAt = "2026-10-01T12:00:00", Camera = "X-T5", Event = oldFolder }; catalog.SaveFiles([original]);
        var incoming = FileAt("new.jpg", "additional photograph"); incoming.CapturedAt = "2026-10-03T12:00:00";
        var builder = new PlanBuilder(catalog); var plan = builder.Create("import", source, [incoming], []); var group = plan.Groups[0]; group.Category = "event"; group.Name = "旅行"; group.ExistingFolder = oldFolder; group.Confirmed = true;
        plan = await builder.Prepare(plan.Id, plan.Groups, null, default); Assert.Single(plan.Items, i => i.Action == "move"); Assert.Single(plan.Items, i => i.Action == "copy"); Assert.All(plan.Items, i => Assert.Contains("2026-10-01~10-03_旅行", i.Destination));
        var engine = new OperationEngine(catalog); await engine.Execute(plan.Id, plan.Revision, null, default); Assert.False(Directory.Exists(Path.Combine(catalog.Library, oldFolder))); Assert.True(File.Exists(incoming.Path));
        await engine.Undo(plan.Id, null, default); Assert.True(File.Exists(oldPath)); Assert.True(File.Exists(incoming.Path)); Assert.Single(catalog.Files());
        Assert.False(Directory.Exists(Path.Combine(catalog.Library,"2026-10-01~10-03_旅行")));
    }
    [Fact] public void FutureCatalogSchemaIsNotReinitialized()
    {
        var future = Path.Combine(root, "Future"); Directory.CreateDirectory(future); string database;
        using(var initial = new Catalog(future)) database = initial.DatabasePath;
        using(var connection=new Microsoft.Data.Sqlite.SqliteConnection(new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder{DataSource=database,Pooling=false}.ToString())){connection.Open();using var command=connection.CreateCommand();command.CommandText="UPDATE schema_info SET version=99";command.ExecuteNonQuery();}
        var before = File.ReadAllBytes(database); Assert.Throws<InvalidDataException>(() => new Catalog(future)); Assert.Equal(before, File.ReadAllBytes(database));
    }
    [Fact] public void MalformedCatalogRecordsNeverReturnAPartialSuccess()
    {
        var file = FileAt("a.jpg", "catalog fixture"); catalog.SaveFiles([file]);
        using(var connection=new Microsoft.Data.Sqlite.SqliteConnection(new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder{DataSource=catalog.DatabasePath,Pooling=false}.ToString())){connection.Open();using var command=connection.CreateCommand();command.CommandText="INSERT INTO files VALUES('broken','broken-path','broken',0,NULL,'{invalid')";command.ExecuteNonQuery();}
        Assert.Throws<System.Text.Json.JsonException>(()=>catalog.Files()); Assert.Throws<System.Text.Json.JsonException>(()=>catalog.Files());
    }
    public void Dispose() { catalog.Dispose(); }

    [Fact] public void OverviewAndAlbumsCountLogicalAssetsAcrossCollections()
    {
        var photo=FileAt("original.jpg","a") with {Event="夏日"};
        var edit=FileAt("edited.jpg","b",photo.AssetId) with {Role="edited",Event="夏日"};
        var shot=FileAt("screen.jpg","c") with {Collection="screenshots",Favorite=true,Event="截图记录"};
        var video=FileAt("movie.mp4","d") with {Collection="downloads",Favorite=true,Event="夏日"};
        var missing=FileAt("offline.jpg","e") with {Missing=true};
        var deleted=FileAt("hidden.jpg","f") with {Trashed=true,Favorite=true};
        catalog.SaveFiles([photo,edit,shot,video,missing,deleted]);
        catalog.Put("album","mix",new Album("mix","混合",[photo.AssetId,shot.AssetId,deleted.AssetId]));
        var home=catalog.Overview();
        Assert.Equal(home.Total-home.Videos,catalog.Query(new(Collection:"photos")).Total);
        Assert.Equal(home.Videos,catalog.Query(new(Collection:"videos")).Total);
        Assert.Equal(4,home.Total); Assert.Equal(1,home.Videos); Assert.Equal(2,home.Favorites);
        Assert.Equal(1,home.Screenshots); Assert.Equal(1,home.Downloads); Assert.Equal(1,home.Review);
        Assert.Equal(1,home.Albums); Assert.Equal(2,home.Events); Assert.Equal(3,home.Recent.Length);
        Assert.Equal(edit.Id,home.Recent.Single(a=>a.Id==photo.AssetId).CoverId);
        var card=Assert.Single(catalog.AlbumCards());
        Assert.Equal(2,card.Count); Assert.Contains(edit.Id,card.Covers); Assert.DoesNotContain(deleted.Id,card.Covers);
        Assert.Equal(2,catalog.Query(new(Collection:"all",Favorites:true)).Total);
        Assert.Single(catalog.Events(new(Collection:"all",AlbumId:"mix",Favorites:true)));
        Assert.Equal("夏日",Assert.Single(catalog.Events(new(Collection:"all",Format:".mp4"))).Name);
        Assert.Empty(catalog.Events(new(Collection:"all",Search:"查询不到")));
        Assert.Equal(3,catalog.Query(new(Collection:"all",Event:"夏日")).Items.SelectMany(a=>a.Files).Count());
        catalog.EditAsset(photo.AssetId,coverId:photo.Id);
        Assert.Contains(photo.Id,Assert.Single(catalog.AlbumCards()).Covers);
    }

    [Fact] public void RecentPhotosAreBoundedAndDoNotLeakTrashedOrMissingCovers()
    {
        catalog.SaveFiles(Enumerable.Range(0,60).Select(i=>FileAt("img"+i+".jpg","x") with {
            CapturedAt=new DateTime(2026,9,1).AddHours(i).ToString("s"),
            Missing=i==58,Trashed=i==59,Favorite=i%5==0
        }));
        var page=catalog.Overview();
        Assert.Equal(24,page.Recent.Length);
        Assert.Equal("img57.jpg",page.Recent[0].Name);
        Assert.Equal(59,page.Total);
        Assert.DoesNotContain(page.Recent,x=>x.Missing || x.Files.Any(f=>f.Trashed));
    }
}
