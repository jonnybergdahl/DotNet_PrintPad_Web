using Microsoft.Extensions.DependencyInjection;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

namespace Bergdahl.PrintPad.WebApp.Tests;

public class ApiTests : IDisposable
{
    private readonly TestApp _app = new();

    public void Dispose() => _app.Dispose();

    [Theory]
    [InlineData("/api/folders/tree")]
    [InlineData("/api/folders?path=")]
    [InlineData("/api/files/raw?path=a.txt")]
    [InlineData("/api/settings")]
    [InlineData("/api/search?query=x")]
    public async Task Api_Requires_Sign_In(string url)
    {
        _app.Credentials.SetCredentials(TestApp.Username, TestApp.Password);
        var res = await _app.CreateClient().GetAsync(url);
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
    }

    [Fact]
    public async Task App_Page_Redirects_To_Login_And_Login_Page_Is_Public()
    {
        var client = _app.CreateClient();
        var res = await client.GetAsync("/");
        Assert.Equal(HttpStatusCode.Redirect, res.StatusCode);
        Assert.StartsWith("/login.html", res.Headers.Location!.PathAndQuery);

        foreach (var asset in new[] { "/login.html", "/css/theme.css", "/css/app.css", "/js/theme.js", "/assets/app-icon.svg", "/assets/favicon.svg" })
        {
            var response = await client.GetAsync(asset);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoCache, asset);
        }
        Assert.Equal(HttpStatusCode.Redirect, (await client.GetAsync("/js/app.js")).StatusCode);
    }

    [Fact]
    public async Task Tree_And_Folder_Are_Returned()
    {
        _app.WriteFile("Case/description.md", "# Case");
        _app.WriteFile("Case/lid.step");
        var client = await _app.CreateSignedInClientAsync();

        var tree = await client.GetFromJsonAsync<JsonElement>("/api/folders/tree");
        Assert.Equal("Case", tree.GetProperty("root").GetProperty("children")[0].GetProperty("name").GetString());

        var folder = await client.GetFromJsonAsync<JsonElement>("/api/folders?path=Case");
        Assert.Equal("# Case", folder.GetProperty("description").GetString());
        Assert.Equal("step", folder.GetProperty("models")[0].GetProperty("kind").GetString());
    }

    [Fact]
    public async Task Errors_Are_Json_With_The_Right_Status()
    {
        var client = await _app.CreateSignedInClientAsync();

        var notFound = await client.GetAsync("/api/folders?path=Nope");
        Assert.Equal(HttpStatusCode.NotFound, notFound.StatusCode);
        Assert.Contains("Nope", (await notFound.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());

        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/folders?path=../x")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/files/raw?path=../appsettings.json")).StatusCode);
    }

    [Fact]
    public async Task Description_And_Topics_Are_Saved()
    {
        _app.WriteFile("Case/x.txt");
        var client = await _app.CreateSignedInClientAsync();

        var put = await client.PutAsync("/api/folders/description?path=Case", new StringContent("# New\n\nText", Encoding.UTF8, "text/plain"));
        Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        Assert.Equal("# New\n\nText", File.ReadAllText(Path.Combine(_app.DesignsPath, "Case", "description.md")));

        var topics = await client.PutAsJsonAsync("/api/folders/topics?path=Case", new { topics = new[] { "PLA", "enclosure" } });
        var saved = await topics.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["pla", "enclosure"], saved.GetProperty("topics").EnumerateArray().Select(t => t.GetString()));

        var all = await client.GetFromJsonAsync<JsonElement>("/api/topics");
        Assert.Equal(2, all.GetArrayLength());
    }

    [Fact]
    public async Task Upload_Asks_Before_Replacing()
    {
        _app.WriteFile("Case/lid.step", "old");
        var client = await _app.CreateSignedInClientAsync();

        MultipartFormDataContent Form()
        {
            var form = new MultipartFormDataContent();
            form.Add(new ByteArrayContent("new"u8.ToArray()), "files", "lid.step");
            form.Add(new ByteArrayContent("pdf"u8.ToArray()), "files", "drawing.pdf");
            return form;
        }

        var conflict = await client.PostAsync("/api/files/upload?folder=Case", Form());
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        var body = await conflict.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["lid.step"], body.GetProperty("existing").EnumerateArray().Select(e => e.GetString()));
        // Nothing was stored
        Assert.False(File.Exists(Path.Combine(_app.DesignsPath, "Case", "drawing.pdf")));

        var ok = await client.PostAsync("/api/files/upload?folder=Case&overwrite=true", Form());
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Equal("new", File.ReadAllText(Path.Combine(_app.DesignsPath, "Case", "lid.step")));
        Assert.True(File.Exists(Path.Combine(_app.DesignsPath, "Case", "drawing.pdf")));
    }

    [Fact]
    public async Task Raw_Files_Open_Inline_Only_When_Safe()
    {
        _app.WriteFile("Case/drawing.pdf", "%PDF");
        _app.WriteFile("Case/page.html", "<script>alert(1)</script>");
        _app.WriteFile("Case/icon.svg", "<svg/>");
        var client = await _app.CreateSignedInClientAsync();

        var pdf = await client.GetAsync("/api/files/raw?path=Case/drawing.pdf");
        Assert.Equal("application/pdf", pdf.Content.Headers.ContentType!.MediaType);
        Assert.Null(pdf.Content.Headers.ContentDisposition);

        var html = await client.GetAsync("/api/files/raw?path=Case/page.html");
        Assert.Equal("attachment", html.Content.Headers.ContentDisposition!.DispositionType);

        var svg = await client.GetAsync("/api/files/raw?path=Case/icon.svg");
        Assert.Contains("sandbox", svg.Headers.GetValues("Content-Security-Policy").Single());

        var download = await client.GetAsync("/api/files/download?path=Case/drawing.pdf");
        Assert.Equal("attachment", download.Content.Headers.ContentDisposition!.DispositionType);
        Assert.Equal("drawing.pdf", download.Content.Headers.ContentDisposition.FileNameStar ?? download.Content.Headers.ContentDisposition.FileName?.Trim('"'));
    }

    [Fact]
    public async Task Sc_Thumbnail_Is_Served_As_Png()
    {
        byte[] png = [0x89, 0x50, 0x4E, 0x47];
        _app.WriteScFile("Flange/flange.sc", png);
        _app.WriteScFile("Flange/empty.sc", null);
        var client = await _app.CreateSignedInClientAsync();

        var res = await client.GetAsync("/api/files/thumbnail?path=Flange/flange.sc");
        Assert.Equal("image/png", res.Content.Headers.ContentType!.MediaType);
        Assert.Equal(png, await res.Content.ReadAsByteArrayAsync());

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/files/thumbnail?path=Flange/empty.sc")).StatusCode);
    }

    [Fact]
    public async Task Sc_Files_Are_Converted_To_Glb_With_SolidCraft_Cli_And_Cached()
    {
        if (OperatingSystem.IsWindows()) return; // the stand-in tool is a shell script
        var log = Path.Combine(_app.Root, "cli.log");
        var cli = _app.WriteFakeSolidCraftCli(log);
        var sc = _app.WriteScFile("Flange/flange.sc", null);
        _app.WriteScFile("Flange/bad.sc", null);
        _app.WriteFile("Flange/drawing.pdf");
        var client = await _app.CreateSignedInClientAsync();

        // A tool that doesn't exist is refused, and then there is no mesh
        var refused = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*", solidCraftCli = Path.Combine(_app.Root, "nope") });
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        var saved = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*", solidCraftCli = cli });
        Assert.Equal(cli, (await saved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("solidCraftCliPath").GetString());

        var res = await client.GetAsync("/api/files/model?path=Flange/flange.sc");
        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
        Assert.Equal("model/gltf-binary", res.Content.Headers.ContentType!.MediaType);
        Assert.Equal("glb:" + sc, await res.Content.ReadAsStringAsync());

        // The second request is served from the cache; a changed file is converted again and replaces it
        await client.GetAsync("/api/files/model?path=Flange/flange.sc");
        Assert.Single(File.ReadAllLines(log));
        File.SetLastWriteTimeUtc(sc, DateTime.UtcNow.AddMinutes(1));
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/files/model?path=Flange/flange.sc")).StatusCode);
        Assert.Equal(2, File.ReadAllLines(log).Length);
        Assert.Single(Directory.GetFiles(_app.ModelCachePath));

        // A failed conversion and a file that isn't a SolidCraft design are errors the page falls back from
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/files/model?path=Flange/bad.sc")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/files/model?path=Flange/drawing.pdf")).StatusCode);
        Assert.Single(Directory.GetFiles(_app.ModelCachePath));
    }

    [Fact]
    public async Task Designs_Are_Exported_As_Stl_And_3mf()
    {
        if (OperatingSystem.IsWindows()) return; // the stand-in tool is a shell script
        var log = Path.Combine(_app.Root, "cli.log");
        var cli = _app.WriteFakeSolidCraftCli(log);
        var sc = _app.WriteScFile("Flange/flange.sc", null);
        _app.WriteFile("Flange/Flange Plate.step");
        _app.WriteFile("Flange/drawing.pdf");
        var client = await _app.CreateSignedInClientAsync();
        await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*", solidCraftCli = cli });

        var formats = await client.GetFromJsonAsync<JsonElement>("/api/files/export-formats");
        Assert.Equal(["stl", "3mf"], formats.GetProperty("formats").EnumerateArray().Select(f => f.GetString()));

        var stl = await client.GetAsync("/api/files/export?path=Flange/flange.sc&format=stl");
        Assert.Equal(HttpStatusCode.OK, stl.StatusCode);
        Assert.Equal("model/stl", stl.Content.Headers.ContentType!.MediaType);
        Assert.Equal("flange.stl", stl.Content.Headers.ContentDisposition!.FileNameStar ?? stl.Content.Headers.ContentDisposition.FileName);
        Assert.Equal("stl:" + sc, await stl.Content.ReadAsStringAsync());

        // STEP files are exported too, named after the file
        var threeMf = await client.GetAsync("/api/files/export?path=Flange/Flange%20Plate.step&format=3mf");
        Assert.Equal(HttpStatusCode.OK, threeMf.StatusCode);
        Assert.Equal("model/3mf", threeMf.Content.Headers.ContentType!.MediaType);
        Assert.Equal("Flange Plate.3mf", threeMf.Content.Headers.ContentDisposition!.FileNameStar);

        // Each format is cached on its own, next to the 3D view's GLB
        await client.GetAsync("/api/files/model?path=Flange/flange.sc");
        await client.GetAsync("/api/files/export?path=Flange/flange.sc&format=stl");
        Assert.Equal(3, File.ReadAllLines(log).Length);
        Assert.Equal(3, Directory.GetFiles(_app.ModelCachePath).Length);

        // Other formats and other files are refused
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/files/export?path=Flange/flange.sc&format=obj")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/files/export?path=Flange/drawing.pdf&format=stl")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/files/model?path=Flange/Flange%20Plate.step")).StatusCode);
    }

    [Fact]
    public async Task Exports_Follow_The_Mesh_Quality_Setting()
    {
        if (OperatingSystem.IsWindows()) return; // the stand-in tool is a shell script
        var log = Path.Combine(_app.Root, "cli.log");
        var cli = _app.WriteFakeSolidCraftCli(log);
        _app.WriteScFile("Flange/flange.sc", null);
        var client = await _app.CreateSignedInClientAsync();

        // Standard is the default, and isn't written to printpad.json
        var saved = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*", solidCraftCli = cli });
        Assert.Equal("standard", (await saved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("meshQuality").GetString());
        Assert.Equal("standard", (await client.GetFromJsonAsync<JsonElement>("/api/files/export-formats")).GetProperty("meshQuality").GetString());
        await client.GetAsync("/api/files/export?path=Flange/flange.sc&format=stl");
        Assert.EndsWith("--quality standard", File.ReadAllLines(log)[^1]);

        // Unknown values are refused
        var refused = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*", solidCraftCli = cli, meshQuality = "ultra" });
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);

        // A finer quality is passed to the tool, and makes the file again instead of using the cached one
        saved = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*", solidCraftCli = cli, meshQuality = "Finest" });
        Assert.Equal("finest", (await saved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("meshQuality").GetString());
        Assert.Equal("finest", (await client.GetFromJsonAsync<JsonElement>("/api/files/export-formats")).GetProperty("meshQuality").GetString());
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/files/export?path=Flange/flange.sc&format=stl")).StatusCode);
        Assert.Equal(2, File.ReadAllLines(log).Length);
        Assert.EndsWith("--quality finest", File.ReadAllLines(log)[^1]);
        Assert.Single(Directory.GetFiles(_app.ModelCachePath, "*.stl"));

        // The 3D view's GLB doesn't depend on it
        await client.GetAsync("/api/files/model?path=Flange/flange.sc");
        Assert.DoesNotContain("--quality", File.ReadAllLines(log)[^1]);
    }

    [Fact]
    public async Task Nothing_Is_Exported_Without_A_Tool()
    {
        _app.WriteFile("Flange/flange.step");
        var client = await _app.CreateSignedInClientAsync();
        _app.Factory.Services.GetRequiredService<Services.AppSettingsStore>()
            .Save(new Services.AppSettingsStore.Settings(_app.DesignsPath, "*", Path.Combine(_app.Root, "nope")));

        var formats = await client.GetFromJsonAsync<JsonElement>("/api/files/export-formats");
        Assert.Equal(0, formats.GetProperty("formats").GetArrayLength());
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/files/export?path=Flange/flange.step&format=stl")).StatusCode);
    }

    [Fact]
    public void SolidCraft_Cli_Is_Found_On_The_Path_When_Not_Set()
    {
        var bin = Path.Combine(_app.Root, "bin");
        Directory.CreateDirectory(bin);
        var name = OperatingSystem.IsWindows() ? "solidcraft-cli.exe" : "solidcraft-cli";
        File.WriteAllText(Path.Combine(bin, name), "");
        var pathVariable = string.Join(Path.PathSeparator, Path.Combine(_app.Root, "missing"), bin);

        Assert.Equal(Path.Combine(bin, name), Services.SolidCraftConverter.ResolveCli(null, pathVariable));
        Assert.Null(Services.SolidCraftConverter.ResolveCli(null, Path.Combine(_app.Root, "missing")));
        // A tool set on the Settings page wins, and one that doesn't exist means there is none
        Assert.Null(Services.SolidCraftConverter.ResolveCli(Path.Combine(_app.Root, "nope"), pathVariable));
    }

    [Fact]
    public async Task Sc_Mesh_Is_Not_Found_Without_A_Tool()
    {
        _app.WriteScFile("Flange/flange.sc", null);
        var client = await _app.CreateSignedInClientAsync();
        await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "*" });
        // A missing tool set in printpad.json by hand
        _app.Factory.Services.GetRequiredService<Services.AppSettingsStore>()
            .Save(new Services.AppSettingsStore.Settings(_app.DesignsPath, "*", Path.Combine(_app.Root, "nope")));

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/files/model?path=Flange/flange.sc")).StatusCode);
    }

    [Fact]
    public async Task Folder_Operations_Work_Over_Http()
    {
        var client = await _app.CreateSignedInClientAsync();

        var created = await client.PostAsJsonAsync("/api/folders", new { parent = "", name = "Parts" });
        Assert.Equal("Parts", (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("path").GetString());

        var renamed = await client.PostAsJsonAsync("/api/folders/rename", new { path = "Parts", name = "Spares" });
        Assert.Equal("Spares", (await renamed.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("path").GetString());

        Assert.Equal(HttpStatusCode.OK, (await client.DeleteAsync("/api/folders?path=Spares")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.DeleteAsync("/api/folders?path=")).StatusCode);
    }

    [Fact]
    public async Task Settings_Refuse_A_Missing_Root_And_A_Host_List_That_Locks_Out_The_Caller()
    {
        var client = await _app.CreateSignedInClientAsync();

        var missing = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = Path.Combine(_app.Root, "nope"), allowedHosts = "*" });
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);

        // The test server is called as "localhost"
        var lockedOut = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = _app.DesignsPath, allowedHosts = "example.com" });
        Assert.Equal(HttpStatusCode.BadRequest, lockedOut.StatusCode);
        Assert.False(File.Exists(_app.SettingsFilePath));

        var other = Path.Combine(_app.Root, "Other");
        Directory.CreateDirectory(other);
        File.WriteAllText(Path.Combine(other, "description.md"), "# Other root");
        var ok = await client.PostAsJsonAsync("/api/settings", new { rootDirectory = other, allowedHosts = "example.com;localhost" });
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);

        var json = JsonDocument.Parse(File.ReadAllText(_app.SettingsFilePath)).RootElement;
        Assert.Equal(other, json.GetProperty("RootDirectory").GetString());
        Assert.Equal("example.com;localhost", json.GetProperty("AllowedHosts").GetString());

        // The new root folder is used at once
        var root = await client.GetFromJsonAsync<JsonElement>("/api/folders?path=");
        Assert.Equal("# Other root", root.GetProperty("description").GetString());
    }

    [Theory]
    [InlineData("*", "anything", true)]
    [InlineData("", "anything", true)]
    [InlineData("example.com;localhost", "localhost", true)]
    [InlineData("example.com", "localhost", false)]
    [InlineData("*.example.com", "printpad.example.com", true)]
    [InlineData("*.example.com", "example.com", false)]
    [InlineData("Example.com:8080", "example.com", true)]
    public void Host_Matching_Follows_AllowedHosts_Rules(string allowed, string host, bool expected)
    {
        Assert.Equal(expected, Services.AppSettingsStore.IsHostAllowed(allowed, host));
    }

    [Fact]
    public async Task Search_Finds_Descriptions()
    {
        _app.WriteFile("Case/description.md", "A snap-fit lid");
        var client = await _app.CreateSignedInClientAsync();
        var results = await client.GetFromJsonAsync<JsonElement>("/api/search?query=snap");
        Assert.Equal("Case", results[0].GetProperty("path").GetString());
    }

    [Fact]
    public async Task Search_Finds_File_Names()
    {
        _app.WriteFile("Case/lid-v2.step", "x");
        var client = await _app.CreateSignedInClientAsync();
        var results = await client.GetFromJsonAsync<JsonElement>("/api/search?query=lid-v2");
        Assert.Equal("Case", results[0].GetProperty("path").GetString());
        Assert.Equal("lid-v2.step", results[0].GetProperty("files")[0].GetString());
    }
}
