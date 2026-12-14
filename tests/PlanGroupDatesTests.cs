using MediaLibrary.Core;
using Xunit;

namespace MediaLibrary.Tests;

public sealed class PlanGroupDatesTests : IDisposable
{
    private readonly string root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../.runtime/tests", Guid.NewGuid().ToString("N")));
    private readonly Catalog catalog;
    private readonly string source;

    public PlanGroupDatesTests()
    {
        source = Path.Combine(root, "Source");
        Directory.CreateDirectory(source);
        Directory.CreateDirectory(Path.Combine(root, "Library"));
        catalog = new Catalog(Path.Combine(root, "Library"));
    }

    private MediaFile Fixture(string name, string? capturedAt)
    {
        var file = Path.Combine(source, name);
        File.WriteAllText(file, "isolated synthetic media");
        var info = new FileInfo(file);
        return new MediaFile
        {
            Path = file,
            OriginalPath = file,
            Size = info.Length,
            ModifiedTicks = info.LastWriteTimeUtc.Ticks,
            AssetId = Guid.NewGuid().ToString("N"),
            CapturedAt = capturedAt,
            DateSource = capturedAt == null ? "unknown" : "metadata",
            NeedsReview = capturedAt == null,
            ReviewReason = capturedAt == null ? "未找到可靠的拍摄日期" : null,
        };
    }

    [Fact]
    public async Task UnknownDailyGroupCanPreviewWithoutInventingFileCaptureTime()
    {
        var file = Fixture("unknown.jpg", null);
        var builder = new PlanBuilder(catalog);
        var draft = builder.Create("import", source, [file], []);
        var group = Assert.Single(draft.Groups);
        Assert.Equal("daily", group.Category);
        Assert.Equal("", group.Start);
        Assert.Equal("", group.End);

        group.Start = "2026-11-14";
        group.Confirmed = true;
        var preview = await builder.Prepare(draft.Id, draft.Groups, null, default);
        Assert.Equal("ready", preview.Status);
        var pending = Assert.Single(preview.Items);
        Assert.Equal("pending", pending.Action);
        Assert.Null(pending.File.CapturedAt);
        Assert.True(pending.File.NeedsReview);
        Assert.True(File.Exists(file.Path));

        builder.ConfirmDate(draft.Id, [file.Id], "2026-11-14");
        var dated = catalog.Get<OrganizePlan>("plan", draft.Id)!;
        Assert.Equal("2026-11-14T00:00:00", Assert.Single(dated.Items).File.CapturedAt);
        Assert.Equal("user-date", Assert.Single(dated.Items).File.DateSource);
        Assert.Equal("2026-11-14", Assert.Single(dated.Groups).End);
        var ready = await builder.Prepare(draft.Id, dated.Groups, null, default);
        var item = Assert.Single(ready.Items);
        Assert.Equal("copy", item.Action);
        Assert.Contains("2026-11_日常", item.Destination);
        Assert.True(File.Exists(file.Path));
        Assert.False(File.Exists(item.Destination));
    }

    [Fact]
    public async Task LegacyMissingEndSurvivesSaveReloadAndCategoryChange()
    {
        var builder = new PlanBuilder(catalog);
        var plan = builder.Create("import", source, [Fixture("legacy.jpg", null)], []);
        var group = Assert.Single(plan.Groups);
        group.Start = "2026-11-14";
        group.End = "0001-01-01";
        group.Confirmed = true;
        builder.SaveGroups(plan.Id, plan.Groups);
        var loaded = catalog.Get<OrganizePlan>("plan", plan.Id)!;
        var daily = await builder.Prepare(plan.Id, loaded.Groups, null, default);
        Assert.Equal("ready", daily.Status);
        Assert.Equal("pending", Assert.Single(daily.Items).Action);

        var switched = Assert.Single(daily.Groups);
        switched.Category = "event";
        switched.Name = "旅行";
        builder.SaveGroups(plan.Id, daily.Groups);
        var reopened = catalog.Get<OrganizePlan>("plan", plan.Id)!;
        var eventPreview = await builder.Prepare(plan.Id, reopened.Groups, null, default);
        Assert.Equal("ready", eventPreview.Status);
        Assert.Equal("pending", Assert.Single(eventPreview.Items).Action);
        Assert.Equal("2026-11-14_旅行", Paths.Folder(Assert.Single(eventPreview.Groups)));
    }

    [Theory]
    [InlineData("daily")]
    [InlineData("screenshots")]
    [InlineData("downloads")]
    public void MonthlyCategoriesIgnoreTheirNoneditableEndDate(string category)
    {
        var group = new PlanGroup { Category = category, Start = "2026-11-14", End = "2026-10-01" };
        var expected = category switch
        {
            "daily" => "2026-11_日常",
            "screenshots" => Path.Combine("Screenshots", "2026-11"),
            _ => Path.Combine("Downloads", "2026-11"),
        };
        Assert.Equal(expected, Paths.Folder(group));
        Assert.Equal("2026-10-01", group.End);
    }

    [Fact]
    public async Task EditingMonthlyStartStillRejectsCapturedFilesFromAnotherMonth()
    {
        var builder = new PlanBuilder(catalog);
        var plan = builder.Create("import", source, [Fixture("dated.jpg", "2026-11-01T12:00:00")], []);
        var group = Assert.Single(plan.Groups);
        group.Start = "2026-11-14";
        group.Confirmed = true;
        var preview = await builder.Prepare(plan.Id, plan.Groups, null, default);
        Assert.Equal("copy", Assert.Single(preview.Items).Action);
        Assert.Equal("2026-11-01T12:00:00", Assert.Single(preview.Items).File.CapturedAt);
        group.Start = "2026-12-01";
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => builder.Prepare(plan.Id, plan.Groups, null, default));
        Assert.Contains("月度目录不能包含其他月份", error.Message);
    }

    [Fact]
    public void EventDatesRemainEditableAndValidatedWhenCategoryChanges()
    {
        var group = new PlanGroup { Category = "event", Name = "旅行", Start = "2026-11-14", End = "2026-11-16" };
        Assert.Equal("2026-11-14~11-16_旅行", Paths.Folder(group));
        group.Category = "daily";
        Assert.Equal("2026-11_日常", Paths.Folder(group));
        Assert.Equal("2026-11-16", group.End);
        group.Category = "event";
        Assert.Equal("2026-11-14~11-16_旅行", Paths.Folder(group));
        group.End = "2026-11-13";
        Assert.Contains("结束日期不能早于开始日期", Assert.Throws<InvalidOperationException>(() => Paths.Folder(group)).Message);
        group.End = "not-a-date";
        Assert.Contains("请确认结束日期", Assert.Throws<InvalidOperationException>(() => Paths.Folder(group)).Message);
        group.End = "";
        Assert.Equal("2026-11-14_旅行", Paths.Folder(group));
        group.End = "0001-01-01";
        Assert.Equal("2026-11-14_旅行", Paths.Folder(group));
        group.Start = "0001-01-01";
        Assert.Contains("请确认开始日期", Assert.Throws<InvalidOperationException>(() => Paths.Folder(group)).Message);
    }

    public void Dispose() => catalog.Dispose();
}
