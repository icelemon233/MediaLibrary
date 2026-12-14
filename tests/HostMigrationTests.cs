using MediaLibrary.Core;
using Xunit;

namespace MediaLibrary.Tests;

public sealed class HostMigrationTests
{
    [Fact]
    public void NativeMediaVersionsPreserveTicksBeyondJavascriptIntegerPrecision()
    {
        var first = new MediaFile { Size = 120, ModifiedTicks = 638000000000000001 };
        var second = first with { ModifiedTicks = 638000000000000002 };
        Assert.NotEqual(first.ContentVersion, second.ContentVersion);
        Assert.Contains("638000000000000001", Json.Write(first));
    }

    [Fact]
    public void ExistingStoredFileRecordsLoadWithoutTheNewDerivedVersion()
    {
        var old = "{\"id\":\"old-file-id\",\"path\":\"C:\\\\Fixture\\\\photo.jpg\",\"assetId\":\"old-asset-id\",\"size\":120,\"modifiedTicks\":638000000000000001,\"favorite\":true,\"tags\":[\"kept\"]}";
        var file = Json.Read<MediaFile>(old);
        Assert.Equal("old-file-id", file.Id);
        Assert.Equal("old-asset-id", file.AssetId);
        Assert.True(file.Favorite);
        Assert.Equal(["kept"], file.Tags);
        Assert.Equal("120:638000000000000001", file.ContentVersion);
    }

    [Fact]
    public void FreshInstallDoesNotGuessOrCreateALibrary()
    {
        var root=Path.Combine(AppContext.BaseDirectory,"../../../../.runtime/onboarding-"+Guid.NewGuid().ToString("N"));
        var data=Path.Combine(root,"AppData");
        var library=Path.Combine(root,"Selected");
        Directory.CreateDirectory(library);
        try{
            using var app=new ApplicationService(data,null,"","",false);
            Assert.Null(app.Catalog);
            Assert.Equal("",app.Settings.Library);
            app.SaveSettings(app.Settings with {Theme="dark"});
            Assert.Null(app.Catalog);
            var settings=app.Settings with {Library=library};
            Assert.Throws<InvalidOperationException>(()=>app.SaveSettings(settings));
            Assert.False(Directory.Exists(Path.Combine(library,".medialibrary")));
            app.ApproveSource(library);
            app.SaveSettings(settings);
            Assert.NotNull(app.Catalog);
            Assert.Equal(0,app.Catalog!.Overview().Total);
            Assert.Throws<InvalidOperationException>(()=>app.SaveSettings(settings with {Library=""}));
            Assert.Equal("dark",app.Settings.Theme);
        }finally{Directory.Delete(root,true);}
    }
}
