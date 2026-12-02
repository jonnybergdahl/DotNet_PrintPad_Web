using System.Net;
using System.Text;
using System.Text.Json;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace Bergdahl.PrintPad.WebApp.Tests;

public class McpTests : IDisposable
{
    private readonly TestApp _app = new();

    public void Dispose() => _app.Dispose();

    private async Task<McpClient> ConnectAsync()
    {
        var apiKey = _app.Credentials.GenerateApiKey();
        var http = _app.CreateClient();
        var transport = new HttpClientTransport(new HttpClientTransportOptions
        {
            Endpoint = new Uri(http.BaseAddress!, "/mcp"),
            AdditionalHeaders = new Dictionary<string, string> { ["Authorization"] = $"Bearer {apiKey}" },
        }, http, null, true);
        return await McpClient.CreateAsync(transport);
    }

    private static string Text(CallToolResult result) =>
        string.Concat(result.Content.OfType<TextContentBlock>().Select(c => c.Text));

    private static JsonElement Json(CallToolResult result)
    {
        Assert.True(result.IsError != true, Text(result));
        return JsonDocument.Parse(Text(result)).RootElement;
    }

    private static Task<HttpResponseMessage> PostInitialize(HttpClient http, string? apiKey)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/mcp")
        {
            Content = new StringContent(
                """{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}""",
                Encoding.UTF8, "application/json"),
        };
        request.Headers.Accept.ParseAdd("application/json");
        request.Headers.Accept.ParseAdd("text/event-stream");
        if (apiKey != null) request.Headers.Add("X-Api-Key", apiKey);
        return http.SendAsync(request);
    }

    [Fact]
    public async Task Mcp_Requires_The_Api_Key()
    {
        var http = _app.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await PostInitialize(http, null)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await PostInitialize(http, "pp_guess")).StatusCode);

        var key = _app.Credentials.GenerateApiKey();
        Assert.Equal(HttpStatusCode.Unauthorized, (await PostInitialize(http, key + "x")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await PostInitialize(http, key)).StatusCode);

        _app.Credentials.RevokeApiKey();
        Assert.Equal(HttpStatusCode.Unauthorized, (await PostInitialize(http, key)).StatusCode);
    }

    [Fact]
    public async Task The_Api_Key_Does_Not_Open_The_Rest_Of_The_App()
    {
        var key = _app.Credentials.GenerateApiKey();
        var http = _app.CreateClient();
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/folders/tree");
        request.Headers.Add("Authorization", $"Bearer {key}");
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.SendAsync(request)).StatusCode);
    }

    [Fact]
    public async Task Tools_Cannot_Delete_Rename_Or_Upload()
    {
        await using var client = await ConnectAsync();
        var names = (await client.ListToolsAsync()).Select(t => t.Name).Order().ToList();
        Assert.Equal(
            ["create_folder", "find_by_topic", "list_folders", "list_topics", "read_folder", "search_designs", "set_topics", "update_description"],
            names);
    }

    [Fact]
    public async Task Folders_Can_Be_Read_And_Their_Docs_Edited()
    {
        _app.WriteFile("Enclosures/Case/description.md", "# Case");
        _app.WriteFile("Enclosures/Case/description.meta", "esp32");
        _app.WriteFile("Enclosures/Case/lid.step");
        _app.WriteFile("Enclosures/Case/drawing.pdf");
        await using var client = await ConnectAsync();

        var tree = Json(await client.CallToolAsync("list_folders", new Dictionary<string, object?>()));
        Assert.Equal("Enclosures", tree.GetProperty("folders")[0].GetProperty("name").GetString());

        var folder = Json(await client.CallToolAsync("read_folder", new Dictionary<string, object?> { ["path"] = "Enclosures/Case" }));
        Assert.Equal("# Case", folder.GetProperty("description").GetString());
        Assert.Equal("lid.step", folder.GetProperty("models")[0].GetProperty("name").GetString());
        var files = folder.GetProperty("files");
        Assert.Equal(1, files.GetArrayLength());
        Assert.Equal("drawing.pdf", files[0].GetProperty("name").GetString());

        await client.CallToolAsync("update_description", new Dictionary<string, object?> { ["path"] = "Enclosures/Case", ["markdown"] = "# Updated" });
        Assert.Equal("# Updated", File.ReadAllText(Path.Combine(_app.DesignsPath, "Enclosures", "Case", "description.md")));

        var topics = Json(await client.CallToolAsync("set_topics", new Dictionary<string, object?> { ["path"] = "Enclosures/Case", ["topics"] = new[] { "ESP32", "PETG" } }));
        Assert.Equal(["esp32", "petg"], topics.GetProperty("topics").EnumerateArray().Select(t => t.GetString()));

        var found = Json(await client.CallToolAsync("find_by_topic", new Dictionary<string, object?> { ["topics"] = "petg" }));
        Assert.Equal("Enclosures/Case", found[0].GetProperty("path").GetString());

        var created = Json(await client.CallToolAsync("create_folder", new Dictionary<string, object?> { ["parent"] = "Enclosures", ["name"] = "Lid" }));
        Assert.Equal("Enclosures/Lid", created.GetProperty("path").GetString());
    }

    [Fact]
    public async Task Bad_Paths_Become_Tool_Errors()
    {
        await using var client = await ConnectAsync();
        var result = await client.CallToolAsync("read_folder", new Dictionary<string, object?> { ["path"] = "../outside" });
        Assert.True(result.IsError);
        Assert.Contains("Invalid path", Text(result));
    }
}
