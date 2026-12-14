using Microsoft.Data.Sqlite;

namespace MediaLibrary.Core;

public sealed class Catalog : IDisposable
{
    private readonly object gate = new();
    private readonly SqliteConnection db;
    private List<MediaFile>? cache;
    public string Library { get; }
    public string DataDirectory { get; }
    public string DatabasePath { get; }
    public Catalog(string library, string? dataDirectory = null)
    {
        Library = Paths.Canonical(library);
        Paths.ValidateLibrary(Library);
        DataDirectory = dataDirectory ?? Path.Combine(Library, ".medialibrary");
        Directory.CreateDirectory(DataDirectory);
        DatabasePath = Path.Combine(DataDirectory, "catalog.db");
        if (File.Exists(DatabasePath) && new FileInfo(DatabasePath).Length > 0)
        {
            using var validation = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = DatabasePath, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString()); validation.Open();
            using var probe = validation.CreateCommand(); probe.CommandText = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'";
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase); using (var reader = probe.ExecuteReader()) while (reader.Read()) names.Add(reader.GetString(0));
            if (names.Count > 0)
            {
                if (!names.Contains("schema_info") || !names.Contains("files") || !names.Contains("documents")) throw new InvalidDataException("图库资料结构不完整，原资料已保留。请恢复有效备份。");
                probe.CommandText = "SELECT version FROM schema_info"; if (Convert.ToInt32(probe.ExecuteScalar()) != 1) throw new InvalidDataException("图库版本不受支持，请使用更新版本。原资料已保留。");
            }
        }
        db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = DatabasePath, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false }.ToString());
        try {
        db.Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=10000; CREATE TABLE IF NOT EXISTS schema_info(version INTEGER NOT NULL); INSERT INTO schema_info SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM schema_info); CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,path TEXT NOT NULL COLLATE NOCASE UNIQUE,asset TEXT NOT NULL,size INTEGER NOT NULL,hash TEXT,data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS file_size ON files(size); CREATE INDEX IF NOT EXISTS file_asset ON files(asset); CREATE TABLE IF NOT EXISTS documents(kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));";
        cmd.ExecuteNonQuery();
        cmd.CommandText = "SELECT version FROM schema_info";
        if (Convert.ToInt32(cmd.ExecuteScalar()) != 1) throw new InvalidDataException("图库版本不受支持，请使用更新版本。原资料已保留。");
        var previousRoot = Get<string>("meta", "libraryRoot");
        if (previousRoot != null && !previousRoot.Equals(Library, StringComparison.OrdinalIgnoreCase))
        {
            string Rebase(string path) => path.Equals(previousRoot, StringComparison.OrdinalIgnoreCase) ? Library : Paths.IsInside(previousRoot, path) ? Path.Combine(Library, Path.GetRelativePath(previousRoot, path)) : path;
            var rows = Files(); foreach (var f in rows) { f.Path = Rebase(f.Path); f.OriginalPath = Rebase(f.OriginalPath); } SaveFiles(rows);
            foreach (var p in All<OrganizePlan>("plan")) { p.Library = Rebase(p.Library); p.Source = Rebase(p.Source); foreach (var i in p.Items) { i.File.Path = Rebase(i.File.Path); i.File.OriginalPath = Rebase(i.File.OriginalPath); if (i.Destination != null) i.Destination = Rebase(i.Destination); } Put("plan", p.Id, p); }
            foreach (var j in All<JournalEntry>("journal")) { j.Source = Rebase(j.Source); j.Destination = Rebase(j.Destination); Put("journal", j.Id, j); }
        }
        Put("meta", "libraryRoot", Library);
        } catch { db.Dispose(); throw; }
    }
    public List<MediaFile> Files()
    {
        lock (gate)
        {
            if (cache == null)
            {
                using var cmd = db.CreateCommand(); cmd.CommandText = "SELECT data FROM files";
                using var reader = cmd.ExecuteReader(); var loaded = new List<MediaFile>();
                while (reader.Read()) loaded.Add(Json.Read<MediaFile>(reader.GetString(0)));
                cache = loaded;
            }
            return cache.Select(f => f with { Tags = [.. f.Tags] }).ToList();
        }
    }
    public void SaveFiles(IEnumerable<MediaFile> files)
    {
        lock (gate)
        {
            using var tx = db.BeginTransaction();
            foreach (var file in files)
            {
                using var cmd = db.CreateCommand(); cmd.Transaction = tx;
                cmd.CommandText = "INSERT INTO files(id,path,asset,size,hash,data) VALUES($id,$path,$asset,$size,$hash,$data) ON CONFLICT(id) DO UPDATE SET path=excluded.path,asset=excluded.asset,size=excluded.size,hash=excluded.hash,data=excluded.data";
                cmd.Parameters.AddWithValue("$id", file.Id); cmd.Parameters.AddWithValue("$path", file.Path); cmd.Parameters.AddWithValue("$asset", file.AssetId); cmd.Parameters.AddWithValue("$size", file.Size); cmd.Parameters.AddWithValue("$hash", (object?)file.Hash ?? DBNull.Value); cmd.Parameters.AddWithValue("$data", Json.Write(file)); cmd.ExecuteNonQuery();
            }
            tx.Commit(); cache = null;
        }
    }
    public int Count { get { lock (gate) { using var command = db.CreateCommand(); command.CommandText = "SELECT COUNT(*) FROM files"; return Convert.ToInt32(command.ExecuteScalar()); } } }
    public void CacheHashes(IEnumerable<MediaFile> files)
    {
        lock(gate)
        {
            using var transaction=db.BeginTransaction();
            foreach(var file in files)
            {
                using var command=db.CreateCommand();command.Transaction=transaction;command.CommandText="UPDATE files SET hash=$hash,data=json_set(data,'$.hash',$hash) WHERE id=$id AND size=$size AND json_extract(data,'$.modifiedTicks')=$ticks";
                command.Parameters.AddWithValue("$hash",file.Hash!);command.Parameters.AddWithValue("$id",file.Id);command.Parameters.AddWithValue("$size",file.Size);command.Parameters.AddWithValue("$ticks",file.ModifiedTicks);command.ExecuteNonQuery();
            }
            transaction.Commit();cache=null;
        }
    }
    public MediaFile? FindFile(string id)
    {
        lock (gate) { using var command = db.CreateCommand(); command.CommandText = "SELECT data FROM files WHERE id=$id"; command.Parameters.AddWithValue("$id", id); return command.ExecuteScalar() is string data ? Json.Read<MediaFile>(data) : null; }
    }
    public MediaFile[] AssetFiles(string asset)
    {
        lock (gate) { using var command = db.CreateCommand(); command.CommandText = "SELECT data FROM files WHERE asset=$asset"; command.Parameters.AddWithValue("$asset", asset); using var reader = command.ExecuteReader(); var files = new List<MediaFile>(); while (reader.Read()) files.Add(Json.Read<MediaFile>(reader.GetString(0))); return files.ToArray(); }
    }
    public void SaveScan(List<MediaFile> scanned)
    {
        var previous = Files().ToDictionary(f => f.Path, StringComparer.OrdinalIgnoreCase);
        foreach (var group in scanned.GroupBy(f => f.AssetId))
        {
            var asset = group.Select(f => previous.GetValueOrDefault(f.Path)?.AssetId).FirstOrDefault(a => a != null) ?? group.Key;
            foreach (var file in group)
            {
                if (previous.TryGetValue(file.Path, out var old))
                {
                    file.Id = old.Id; file.AssetId = old.AssetId; file.Favorite = old.Favorite; file.Tags = old.Tags; file.OriginalPath = old.OriginalPath;
                    if (old.Size == file.Size && old.ModifiedTicks == file.ModifiedTicks) file.Hash = old.Hash;
                    if (old.Trashed) file.Trashed = true;
                    if (old.DateSource.StartsWith("user-", StringComparison.Ordinal)) { file.CapturedAt = old.CapturedAt; file.DateSource = old.DateSource; file.NeedsReview = old.NeedsReview; file.ReviewReason = old.ReviewReason; }
                }
                else file.AssetId = asset;
            }
        }
        // Incomplete enumeration must not infer deletion. Missing items are reconciled explicitly.
        var scannedPaths = scanned.Select(f => f.Path).ToHashSet(StringComparer.OrdinalIgnoreCase);
        MetadataScanner.UpdateCompanions(scanned);
        var scannedIds = scanned.Select(f => f.Id).ToHashSet();
        var unavailable = previous.Values.Where(f => !f.Trashed && !scannedIds.Contains(f.Id) && !scannedPaths.Contains(f.Path) && !File.Exists(f.Path)).Select(f => f with { Missing = true });
        SaveFiles(scanned.Concat(unavailable));
    }
    public async Task ReconcileMovedFiles(List<MediaFile> scanned, CancellationToken token)
    {
        var known = Files(); var knownPaths = known.Select(f => f.Path).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var missing = known.Where(f => !f.Trashed && f.Hash != null && !File.Exists(f.Path)).GroupBy(f => f.Size).ToDictionary(g => g.Key, g => g.ToArray()); var claimed = new HashSet<string>();
        foreach (var file in scanned.Where(f => !knownPaths.Contains(f.Path)))
        {
            if (!missing.TryGetValue(file.Size, out var candidates)) continue; token.ThrowIfCancellationRequested();
            file.Hash ??= await Paths.Hash(file.Path, token); var matches = candidates.Where(old => old.Hash == file.Hash && !claimed.Contains(old.Id)).ToArray();
            if (matches.Length != 1) continue; var original = matches[0]; claimed.Add(original.Id);
            file.Id = original.Id; file.AssetId = original.AssetId; file.Favorite = original.Favorite; file.Tags = original.Tags; file.OriginalPath = original.OriginalPath;
            if (original.DateSource.StartsWith("user-", StringComparison.Ordinal)) { file.CapturedAt = original.CapturedAt; file.DateSource = original.DateSource; file.NeedsReview = original.NeedsReview; file.ReviewReason = original.ReviewReason; }
        }
    }
    public void Put<T>(string kind, string id, T value)
    {
        lock (gate)
        {
            using var cmd = db.CreateCommand(); cmd.CommandText = "INSERT INTO documents VALUES($kind,$id,$data) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data";
            cmd.Parameters.AddWithValue("$kind", kind); cmd.Parameters.AddWithValue("$id", id); cmd.Parameters.AddWithValue("$data", Json.Write(value)); cmd.ExecuteNonQuery();
        }
    }
    public T? Get<T>(string kind, string id)
    {
        lock (gate)
        {
            using var cmd = db.CreateCommand(); cmd.CommandText = "SELECT data FROM documents WHERE kind=$kind AND id=$id"; cmd.Parameters.AddWithValue("$kind", kind); cmd.Parameters.AddWithValue("$id", id);
            return cmd.ExecuteScalar() is string json ? Json.Read<T>(json) : default;
        }
    }
    public List<T> All<T>(string kind)
    {
        lock (gate)
        {
            using var cmd = db.CreateCommand(); cmd.CommandText = "SELECT data FROM documents WHERE kind=$kind ORDER BY rowid DESC"; cmd.Parameters.AddWithValue("$kind", kind); using var reader = cmd.ExecuteReader(); var rows = new List<T>();
            while (reader.Read()) rows.Add(Json.Read<T>(reader.GetString(0))); return rows;
        }
    }
    public void Remove(string kind, string id)
    {
        lock (gate) { using var cmd = db.CreateCommand(); cmd.CommandText = "DELETE FROM documents WHERE kind=$kind AND id=$id"; cmd.Parameters.AddWithValue("$kind", kind); cmd.Parameters.AddWithValue("$id", id); cmd.ExecuteNonQuery(); }
    }
    public void RemoveFile(string id)
    {
        lock (gate) { using var cmd = db.CreateCommand(); cmd.CommandText = "DELETE FROM files WHERE id=$id"; cmd.Parameters.AddWithValue("$id", id); cmd.ExecuteNonQuery(); cache = null; }
    }
    private Asset[] BuildAssets(MediaFile[] files)
    {
        var covers = new Dictionary<string, string>();
        lock (gate) { using var command = db.CreateCommand(); command.CommandText = "SELECT id,data FROM documents WHERE kind='cover'"; using var reader = command.ExecuteReader(); while (reader.Read()) covers[reader.GetString(0)] = Json.Read<string>(reader.GetString(1)); }
        return files.GroupBy(f => f.AssetId).Select(group =>
        {
            var rows = group.OrderBy(f => f.Missing ? 1 : 0).ThenBy(f => f.Role == "edited" ? 0 : f.Kind == "photo" ? 1 : f.Kind == "video" ? 2 : 3).ToArray();
            var selected = covers.GetValueOrDefault(group.Key);
            var cover = rows.FirstOrDefault(f => f.Id == selected && !f.Missing) ?? rows[0];
            return new Asset(group.Key, cover.Id, cover.Name, cover.CapturedAt, cover.Camera, cover.Event, cover.Collection, cover.Kind, cover.Width, cover.Height, rows.Any(f => f.Favorite), rows.SelectMany(f => f.Tags).Distinct().ToArray(), rows.Any(f => f.NeedsReview), rows.All(f => f.Missing), rows);
        }).ToArray();
    }

    private IEnumerable<Asset> Filter(Asset[] all, CatalogQuery query)
    {
        IEnumerable<Asset> result = all;
        if (query.Collection is "library" or "screenshots" or "downloads") result = result.Where(a => a.Collection == query.Collection);
        if (query.Collection == "videos") result = result.Where(a => a.Kind == "video");
        if (query.Collection == "photos") result = result.Where(a => a.Kind != "video");
        if (query.Collection == "review") result = result.Where(a => a.NeedsReview || a.Missing);
        if (query.Favorites) result = result.Where(a => a.Favorite);
        if (query.Event != null && query.Event.Length > 0) result = result.Where(a => a.Event == query.Event);
        if (query.Camera != null && query.Camera.Length > 0) result = result.Where(a => a.Camera == query.Camera);
        if (query.Kind != null && query.Kind.Length > 0) result = result.Where(a => a.Files.Any(f => f.Kind == query.Kind));
        if (query.Format != null && query.Format.Length > 0) result = result.Where(a => a.Files.Any(f => f.Extension == query.Format));
        if (!string.IsNullOrEmpty(query.From)) result = result.Where(a => string.CompareOrdinal(a.CapturedAt, query.From) >= 0);
        if (!string.IsNullOrEmpty(query.To)) result = result.Where(a => a.CapturedAt is { Length: >= 10 } date && string.CompareOrdinal(date[..10], query.To) <= 0);
        if (!string.IsNullOrWhiteSpace(query.Search)) result = result.Where(a => (a.Name + " " + a.Event + " " + a.Camera + " " + string.Join(' ', a.Tags) + " " + string.Join(' ', a.Files.Select(f => f.Name))).Contains(query.Search, StringComparison.OrdinalIgnoreCase));
        if (!string.IsNullOrEmpty(query.AlbumId)) { var ids = Get<Album>("album", query.AlbumId)?.AssetIds.Select(ResolveAsset).ToHashSet() ?? []; result = result.Where(a => ids.Contains(a.Id)); }
        return result;
    }

    public CatalogPage Query(CatalogQuery query)
    {
        var files = Files().Where(f => f.Trashed == (query.Collection == "trash")).ToArray();
        var all = BuildAssets(files);
        var ordered = Filter(all, query).OrderByDescending(a => a.CapturedAt).ThenBy(a => a.Id).ToArray();
        return new(ordered.Skip(Math.Max(0, query.Offset)).Take(Math.Clamp(query.Limit, 1, 300)).ToArray(),
            ordered.Length, all.Select(a => a.Event).Where(x => x.Length > 0).Distinct().Order().ToArray(),
            all.Select(a => a.Camera).Where(x => x.Length > 0).Distinct().Order().ToArray(),
            files.Select(f => f.Extension).Distinct().Order().ToArray(), files.Sum(f => f.Size));
    }

    public HomeOverview Overview()
    {
        var all = BuildAssets(Files().Where(f => !f.Trashed).ToArray());
        // Preserve the same group/cover identity as the timeline. Never decode
        // or send the entire catalog just to paint a small recent stack.
        var recent = all.Where(a => !a.Missing && a.Kind is "photo" or "video" or "raw")
            .OrderByDescending(a => a.CapturedAt).ThenBy(a => a.Id).Take(24).ToArray();
        int albums;
        lock (gate)
        {
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT count(*) FROM documents WHERE kind='album'";
            albums = Convert.ToInt32(cmd.ExecuteScalar());
        }
        return new(all.Length, all.Count(a => a.Kind == "video"), all.Count(a => a.Favorite),
            all.Count(a => a.Collection == "screenshots"), all.Count(a => a.Collection == "downloads"),
            all.Count(a => a.NeedsReview || a.Missing), albums,
            all.Select(a => a.Event).Where(s => !string.IsNullOrWhiteSpace(s)).Distinct().Count(), recent);
    }

    public EventCard[] Events(CatalogQuery query)
    {
        var all = BuildAssets(Files().Where(f => !f.Trashed).ToArray());
        return Filter(all, query with { Event = null }).Where(a => !string.IsNullOrWhiteSpace(a.Event))
            .GroupBy(a => a.Event).Select(g =>
            {
                var cover = g.OrderBy(a => a.Missing).ThenByDescending(a => a.CapturedAt).ThenBy(a => a.Id).First();
                return new EventCard(g.Key, g.Count(), cover.CoverId, g.Min(a=>a.CapturedAt), g.Max(a=>a.CapturedAt));
            }).OrderByDescending(g => g.Start).ThenBy(g => g.Name).ToArray();
    }

    public AlbumCard[] AlbumCards()
    {
        var covers = BuildAssets(Files().Where(f=>!f.Trashed).ToArray()).ToDictionary(a=>a.Id);
        var albums = All<Album>("album");
        // Resolve legacy duplicate references once per collection rather
        // than once per row by loading the small alias table together.
        var aliases=new Dictionary<string,string>();
        lock(gate)
        {
            using var cmd=db.CreateCommand();
            cmd.CommandText="SELECT id,data FROM documents WHERE kind='alias'";
            using var reader=cmd.ExecuteReader();
            while(reader.Read()) aliases[reader.GetString(0)]=Json.Read<string>(reader.GetString(1));
        }
        string CanonicalId(string id)
        {
            int depth=0;
            while(aliases.TryGetValue(id,out var next))
            {
                if(++depth>64) throw new InvalidDataException("相册关联记录异常。");
                id=next;
            }
            return id;
        }
        return albums.Select(album=>{
            var assets=album.AssetIds.Select(CanonicalId).Distinct().Where(covers.ContainsKey)
                .Select(id=>covers[id]).ToArray();
            return new AlbumCard(album,assets.Length,assets.Where(a=>!a.Missing)
                .OrderByDescending(a=>a.CapturedAt).Take(3).Select(a=>a.CoverId).ToArray());
        }).ToArray();
    }

    public void EditAsset(string assetId, bool? favorite = null, string[]? tags = null, string? coverId = null)
    {
        var files = AssetFiles(assetId);
        if (files.Length == 0) throw new InvalidOperationException("找不到这组文件。");
        foreach (var f in files) { if (favorite.HasValue) f.Favorite = favorite.Value; if (tags != null) f.Tags = tags.Where(t => t.Trim().Length > 0).Select(t => t.Trim()[..Math.Min(60, t.Trim().Length)]).Distinct().Take(100).ToArray(); }
        if (coverId != null) { if (!files.Any(f => f.Id == coverId)) throw new InvalidOperationException("封面不属于这一组。"); Put("cover", assetId, coverId); }
        SaveFiles(files);
    }
    public void LinkAssets(string target, string[] assets)
    {
        var files = Files(); if (!files.Any(f => f.AssetId == target)) throw new InvalidOperationException("找不到目标照片。");
        var rows = files.Where(f => assets.Contains(f.AssetId)).ToArray(); foreach (var file in rows) file.AssetId = target; SaveFiles(rows);
        var linked = AssetFiles(target); MetadataScanner.UpdateCompanions(linked); SaveFiles(linked);
        foreach (var album in All<Album>("album")) Put("album", album.Id, album with { AssetIds = album.AssetIds.Select(a => assets.Contains(a) ? target : a).Distinct().ToArray() });
        foreach (var old in assets.Where(a => a != target)) Put("alias", old, target);
    }
    public string ResolveAsset(string id)
    {
        var seen = new HashSet<string>(); var current = id;
        while (Get<string>("alias", current) is string next) { if (!seen.Add(current) || seen.Count > 64) throw new InvalidDataException("照片关联记录存在循环。"); current = next; }
        return current;
    }
    public void AliasDuplicate(string original, string target)
    {
        target = ResolveAsset(target); if (original == target || Get<string>("alias", original) == target) return;
        var old = AssetFiles(original); var retained = AssetFiles(target);
        if (old.Any(f => !f.Trashed) || retained.Length == 0) return;
        var tags = old.SelectMany(f => f.Tags).Concat(retained.SelectMany(f => f.Tags)).Distinct().ToArray(); var favorite = old.Concat(retained).Any(f => f.Favorite);
        foreach (var file in retained) { file.Favorite = favorite; file.Tags = tags; } SaveFiles(retained); Put("alias", original, target);
    }
    public void Backup(string destination)
    {
        lock (gate) { using var backup = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = destination }.ToString()); backup.Open(); db.BackupDatabase(backup); }
    }
    public void Dispose() { lock (gate) db.Dispose(); }
}
