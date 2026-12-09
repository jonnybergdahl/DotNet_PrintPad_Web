using System.Text;
using Bergdahl.PrintPad.WebApp.Services;

namespace Bergdahl.PrintPad.WebApp.Tests;

public class DesignLibraryTests : IDisposable
{
    private readonly TestApp _app = new();
    private DesignLibrary Library => _app.Library;

    public void Dispose() => _app.Dispose();

    [Fact]
    public void Tree_Lists_Folders_In_Natural_Order_And_Skips_Hidden_Ones()
    {
        _app.WriteFile("Parts/Part 10/a.step");
        _app.WriteFile("Parts/Part 2/notes.txt");
        _app.WriteFile("Parts/.git/config");
        _app.WriteFile("Parts/@eaDir/x");

        var tree = Library.GetTree();

        var parts = Assert.Single(tree.Children);
        Assert.Equal("Parts", parts.Name);
        Assert.Equal(["Part 2", "Part 10"], parts.Children.Select(c => c.Name));
        Assert.Equal("Parts/Part 10", parts.Children[1].Path);
        Assert.True(parts.Children[1].HasModels);
        Assert.False(parts.Children[0].HasModels);
    }

    [Fact]
    public void Folder_Separates_Models_Files_And_Description()
    {
        _app.WriteFile("Case/description.md", "# Case");
        _app.WriteFile("Case/description.meta", "ESP32, enclosure");
        _app.WriteFile("Case/lid.STEP");
        _app.WriteFile("Case/base.stp");
        _app.WriteFile("Case/drawing.pdf");
        _app.WriteScFile("Case/case.sc", null);
        _app.WriteFile("Case/Old/x.txt");

        var folder = Library.GetFolder("Case");

        Assert.Equal("Case", folder.Name);
        Assert.Equal("# Case", folder.Description);
        Assert.Equal(["esp32", "enclosure"], folder.Topics);
        Assert.Equal(["base.stp", "case.sc", "lid.STEP"], folder.Models.Select(m => m.Name));
        Assert.Equal(["step", "sc", "step"], folder.Models.Select(m => m.Kind));
        // The files table lists models too, but not description.md and description.meta
        Assert.Equal(["base.stp", "case.sc", "drawing.pdf", "lid.STEP"], folder.Files.Select(f => f.Name));
        Assert.Equal("Case/Old", Assert.Single(folder.Folders).Path);
    }

    [Fact]
    public void Root_Folder_Is_Named_After_Its_Directory()
    {
        var root = Library.GetFolder("");
        Assert.Equal("Designs", root.Name);
        Assert.Equal("", root.Path);
        Assert.Null(root.Description);
    }

    [Theory]
    [InlineData("../outside")]
    [InlineData("a/../../outside")]
    [InlineData(".hidden")]
    [InlineData("a/./b")]
    public void Paths_Outside_The_Root_Or_Hidden_Are_Rejected(string path)
    {
        var ex = Assert.Throws<DesignException>(() => Library.GetFolder(path));
        Assert.Equal(DesignErrorKind.Invalid, ex.Kind);
    }

    [Fact]
    public void Missing_Folder_Is_Not_Found()
    {
        var ex = Assert.Throws<DesignException>(() => Library.GetFolder("Nope"));
        Assert.Equal(DesignErrorKind.NotFound, ex.Kind);
    }

    [Theory]
    [InlineData("")]
    [InlineData("a/b")]
    [InlineData("a\\b")]
    [InlineData("..")]
    [InlineData(".secret")]
    [InlineData("name.")]
    [InlineData("a:b")]
    public void Invalid_Names_Are_Rejected(string name)
    {
        Assert.Throws<DesignException>(() => DesignLibrary.ValidateName(name));
    }

    [Fact]
    public void Topics_Are_Normalized_And_Written_Comma_Separated()
    {
        _app.WriteFile("Case/x.txt");

        var topics = Library.SetTopics("Case", ["  ESP32 ", "Enclosure, petg", "esp32", "", "multi   word"]);

        Assert.Equal(["esp32", "enclosure", "petg", "multi word"], topics);
        Assert.Equal("esp32, enclosure, petg, multi word", File.ReadAllText(Path.Combine(_app.DesignsPath, "Case", "description.meta")).Trim());

        // Line separated topics are read too
        File.WriteAllText(Path.Combine(_app.DesignsPath, "Case", "description.meta"), "One\nTwo\r\nthree");
        Assert.Equal(["one", "two", "three"], Library.GetTopics("Case"));

        // No topics removes the file
        Library.SetTopics("Case", []);
        Assert.False(File.Exists(Path.Combine(_app.DesignsPath, "Case", "description.meta")));
    }

    [Fact]
    public void Description_Keeps_The_Existing_File_Name_Case()
    {
        var existing = _app.WriteFile("Case/Description.md", "old");

        Library.SaveDescription("Case", "new");

        Assert.Equal("new", File.ReadAllText(existing));
        Assert.Single(Directory.GetFiles(Path.Combine(_app.DesignsPath, "Case")));
    }

    [Fact]
    public void Description_Is_Written_As_Utf8_Without_Bom()
    {
        _app.WriteFile("Case/x.txt");
        Library.SaveDescription("Case", "Åäö");
        var bytes = File.ReadAllBytes(Path.Combine(_app.DesignsPath, "Case", "description.md"));
        Assert.Equal(Encoding.UTF8.GetBytes("Åäö"), bytes);
    }

    [Fact]
    public void All_Topics_Are_Counted()
    {
        _app.WriteFile("A/description.meta", "pla, enclosure");
        _app.WriteFile("B/description.meta", "pla");

        var topics = Library.GetAllTopics();

        Assert.Equal([("enclosure", 1), ("pla", 2)], topics.Select(t => (t.Topic, t.Count)));
        Assert.Equal(["A", "B"], Library.FindByTopics(["PLA"]).Select(r => r.Path));
        Assert.Equal(["A"], Library.FindByTopics(["pla, enclosure"]).Select(r => r.Path));
    }

    [Fact]
    public void Search_Ranks_Names_Before_Topics_Before_Descriptions()
    {
        _app.WriteFile("Holder/description.md", "Nothing here");
        _app.WriteFile("Box/description.meta", "holder");
        _app.WriteFile("Bracket/description.md", "A bracket that works as a holder for cables.");
        _app.WriteFile("Other/description.md", "unrelated");

        var results = Library.Search("holder");

        Assert.Equal(["Holder", "Box", "Bracket"], results.Select(r => r.Path));
        Assert.Contains("holder for cables", results[2].Snippet);
        // Every word must match somewhere
        Assert.Equal(["Bracket"], Library.Search("holder cables").Select(r => r.Path));
    }

    [Fact]
    public void Search_Finds_File_Names_After_Topics_And_Before_Descriptions()
    {
        _app.WriteFile("Box/description.meta", "hinge");
        _app.WriteFile("Lid/Hinge pin.step", "x");
        _app.WriteFile("Lid/Notes on hinge.pdf", "x");
        _app.WriteFile("Lid/base.step", "x");
        _app.WriteFile("Clip/description.md", "Uses a hinge.");
        _app.WriteFile("Other/description.md", "hinge in the description, not the file name");
        _app.WriteFile("Other/.hinge-hidden", "x");

        var results = Library.Search("hinge");

        Assert.Equal(["Box", "Lid", "Clip", "Other"], results.Select(r => r.Path));
        Assert.Equal(["Hinge pin.step", "Notes on hinge.pdf"], results[1].Files);
        Assert.Empty(results[0].Files);
        Assert.Empty(results[3].Files);
        // Words can match different places: the folder name and a file name
        var combined = Library.Search("lid pin");
        Assert.Equal(["Lid"], combined.Select(r => r.Path));
        Assert.Equal(["Hinge pin.step"], combined[0].Files);
        // description.md and description.meta are not searched as file names
        Assert.DoesNotContain(Library.Search("meta"), r => r.Path == "Box");
    }

    [Fact]
    public void Folders_Can_Be_Created_Renamed_Moved_And_Deleted()
    {
        Assert.Equal("Parts", Library.CreateFolder("", "Parts"));
        Assert.Equal("Parts/Gear", Library.CreateFolder("Parts", "Gear"));
        Assert.Throws<DesignException>(() => Library.CreateFolder("Parts", "Gear"));

        Assert.Equal("Parts/Gears", Library.RenameFolder("Parts/Gear", "Gears"));
        // A change in case only works on case-insensitive file systems too
        Assert.Equal("Parts/GEARS", Library.RenameFolder("Parts/Gears", "GEARS"));

        Library.CreateFolder("", "Archive");
        Assert.Equal("Archive/GEARS", Library.MoveFolder("Parts/GEARS", "Archive"));
        Assert.Throws<DesignException>(() => Library.MoveFolder("Archive", "Archive/GEARS"));

        Library.DeleteFolder("Archive");
        Assert.False(Directory.Exists(Path.Combine(_app.DesignsPath, "Archive")));
        Assert.Throws<DesignException>(() => Library.DeleteFolder(""));
        Assert.Throws<DesignException>(() => Library.RenameFolder("", "x"));
    }

    [Fact]
    public async Task Uploads_Refuse_Existing_Names_Unless_Overwriting()
    {
        _app.WriteFile("Case/lid.step", "old");

        await Assert.ThrowsAsync<DesignException>(() =>
            Library.SaveFileAsync("Case", "lid.step", new MemoryStream("new"u8.ToArray()), overwrite: false));
        Assert.Equal("old", File.ReadAllText(Path.Combine(_app.DesignsPath, "Case", "lid.step")));

        var path = await Library.SaveFileAsync("Case", "lid.step", new MemoryStream("new"u8.ToArray()), overwrite: true);
        Assert.Equal("Case/lid.step", path);
        Assert.Equal("new", File.ReadAllText(Path.Combine(_app.DesignsPath, "Case", "lid.step")));
        // No temporary files are left behind
        Assert.Single(Directory.GetFiles(Path.Combine(_app.DesignsPath, "Case")));
    }

    [Fact]
    public async Task Upload_Uses_Only_The_File_Name()
    {
        _app.WriteFile("Case/x.txt");
        var path = await Library.SaveFileAsync("Case", "../../evil.txt", new MemoryStream(), overwrite: false);
        Assert.Equal("Case/evil.txt", path);
    }

    [Fact]
    public void Files_Can_Be_Renamed_And_Deleted()
    {
        _app.WriteFile("Case/a.step");
        _app.WriteFile("Case/b.step");

        Assert.Throws<DesignException>(() => Library.RenameFile("Case/a.step", "b.step"));
        Assert.Equal("Case/c.step", Library.RenameFile("Case/a.step", "c.step"));

        Library.DeleteFile("Case/c.step");
        Assert.False(File.Exists(Path.Combine(_app.DesignsPath, "Case", "c.step")));
        Assert.Throws<DesignException>(() => Library.DeleteFile("Case/c.step"));
    }

    [Fact]
    public void Sc_Thumbnail_Is_Read_From_The_Zip()
    {
        byte[] png = [0x89, 0x50, 0x4E, 0x47, 1, 2, 3];
        _app.WriteScFile("Flange/flange.sc", png);
        _app.WriteScFile("Flange/empty.sc", null);
        _app.WriteFile("Flange/broken.sc", "not a zip");

        Assert.Equal(png, Library.GetScThumbnail("Flange/flange.sc"));
        Assert.Null(Library.GetScThumbnail("Flange/empty.sc"));
        Assert.Null(Library.GetScThumbnail("Flange/broken.sc"));
    }
}
