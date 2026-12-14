using System.Text.Json;
using System.Text.Json.Serialization;

namespace MediaLibrary.Core;

public static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web) { WriteIndented = false, Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) } };
    public static string Write<T>(T value) => JsonSerializer.Serialize(value, Options);
    public static T Read<T>(string value) => JsonSerializer.Deserialize<T>(value, Options) ?? throw new InvalidDataException("资料格式为空。");
}

public sealed record MediaFile
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string AssetId { get; set; } = "";
    public string Path { get; set; } = "";
    public string OriginalPath { get; set; } = "";
    public string Name => System.IO.Path.GetFileName(Path);
    public string Extension => System.IO.Path.GetExtension(Path).ToLowerInvariant();
    public long Size { get; set; }
    public long ModifiedTicks { get; set; }
    public string ContentVersion => Size + ":" + ModifiedTicks;
    public string? Hash { get; set; }
    public string Kind { get; set; } = "photo";
    public string Role { get; set; } = "original";
    public string? CapturedAt { get; set; }
    public string? MetadataTime { get; set; }
    public string? FilenameTime { get; set; }
    public string DateSource { get; set; } = "unknown";
    public string Camera { get; set; } = "Unknown";
    public string? ContentId { get; set; }
    public int Width { get; set; }
    public int Height { get; set; }
    public double Duration { get; set; }
    public string Collection { get; set; } = "library";
    public string Event { get; set; } = "";
    public bool NeedsReview { get; set; }
    public bool AssociationNeedsReview { get; set; }
    public string? ReviewReason { get; set; }
    public bool Missing { get; set; }
    public bool Trashed { get; set; }
    public bool Favorite { get; set; }
    public string[] Tags { get; set; } = [];
}

public sealed record Asset(string Id, string CoverId, string Name, string? CapturedAt, string Camera, string Event, string Collection, string Kind, int Width, int Height, bool Favorite, string[] Tags, bool NeedsReview, bool Missing, MediaFile[] Files);
public sealed record Album(string Id, string Name, string[] AssetIds);
public sealed record CatalogQuery(string Search = "", string Collection = "library", string View = "timeline", string? Event = null, string? Camera = null, string? Kind = null, string? Format = null, string? From = null, string? To = null, string? AlbumId = null, bool Favorites = false, int Offset = 0, int Limit = 120);
public sealed record HomeOverview(int Total, int Videos, int Favorites, int Screenshots, int Downloads, int Review, int Albums, int Events, Asset[] Recent);
public sealed record EventCard(string Name, int Count, string CoverId, string? Start, string? End);
public sealed record AlbumCard(Album Album, int Count, string[] Covers);
public sealed record CatalogPage(Asset[] Items, int Total, string[] Events, string[] Cameras, string[] Formats, long Bytes);

public sealed record PlanGroup
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string Name { get; set; } = "";
    public string Category { get; set; } = "event";
    public string Start { get; set; } = "";
    public string End { get; set; } = "";
    public bool Confirmed { get; set; }
    public string? ExistingFolder { get; set; }
    public string[] FileIds { get; set; } = [];
}
public sealed record PlanItem
{
    public MediaFile File { get; set; } = new();
    public string? Destination { get; set; }
    public string Action { get; set; } = "pending";
    public string? DuplicateOf { get; set; }
    public string? Reason { get; set; }
    public bool PreserveName { get; set; }
    public string? RelativeInEvent { get; set; }
}
public sealed record OrganizePlan
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string Mode { get; set; } = "import";
    public string Source { get; set; } = "";
    public string Library { get; set; } = "";
    public string CreatedAt { get; set; } = DateTimeOffset.UtcNow.ToString("O");
    public string Status { get; set; } = "draft";
    public int Revision { get; set; }
    public List<PlanGroup> Groups { get; set; } = [];
    public List<PlanItem> Items { get; set; } = [];
    public List<string> Errors { get; set; } = [];
    public Dictionary<string, string> PreferredDuplicates { get; set; } = [];
}
public sealed record JournalEntry
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string PlanId { get; set; } = "";
    public string FileId { get; set; } = "";
    public string Source { get; set; } = "";
    public string Destination { get; set; } = "";
    public string Action { get; set; } = "";
    public string Hash { get; set; } = "";
    public string State { get; set; } = "prepared";
    public string? Error { get; set; }
    public string CreatedAt { get; set; } = DateTimeOffset.UtcNow.ToString("O");
}
public sealed record JobState(string Id, string Kind, string Status, string Phase, long Completed, long Total, string? Error = null, string Unit = "files");
public sealed record Settings
{
    public string Library { get; set; } = "";
    public string Theme { get; set; } = "system";
    public bool CloseToTray { get; set; } = true;
    public bool SidebarPinned { get; set; } = true;
}
