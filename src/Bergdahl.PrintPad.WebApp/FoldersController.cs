using Bergdahl.PrintPad.WebApp.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bergdahl.PrintPad.WebApp;

/// <summary>The folder tree, a folder's contents, its description and topics, and folder operations.</summary>
[ApiController]
[Route("api/folders")]
public class FoldersController : ControllerBase
{
    private readonly DesignLibrary _library;

    public FoldersController(DesignLibrary library)
    {
        _library = library;
    }

    public class CreateFolderRequest
    {
        public string? Parent { get; set; }
        public string? Name { get; set; }
    }

    public class RenameRequest
    {
        public string? Path { get; set; }
        public string? Name { get; set; }
    }

    public class MoveRequest
    {
        public string? Path { get; set; }
        public string? Destination { get; set; }
    }

    public class TopicsRequest
    {
        public List<string?>? Topics { get; set; }
    }

    /// <summary>The whole folder tree. When the root folder is missing, says so instead of failing.</summary>
    [HttpGet("tree")]
    public IActionResult Tree()
    {
        if (!_library.RootExists)
        {
            return Ok(new { rootPath = _library.RootPath, root = (object?)null, error = $"The root folder {_library.RootPath} does not exist." });
        }
        return Ok(new { rootPath = _library.RootPath, root = _library.GetTree(), error = (string?)null });
    }

    [HttpGet]
    public IActionResult Get([FromQuery] string? path)
    {
        return Ok(_library.GetFolder(path));
    }

    [HttpPost]
    public IActionResult Create([FromBody] CreateFolderRequest request)
    {
        var path = _library.CreateFolder(request.Parent, request.Name);
        return Ok(new { path });
    }

    [HttpPost("rename")]
    public IActionResult Rename([FromBody] RenameRequest request)
    {
        var path = _library.RenameFolder(request.Path, request.Name);
        return Ok(new { path });
    }

    [HttpPost("move")]
    public IActionResult Move([FromBody] MoveRequest request)
    {
        var path = _library.MoveFolder(request.Path, request.Destination);
        return Ok(new { path });
    }

    [HttpDelete]
    public IActionResult Delete([FromQuery] string? path)
    {
        _library.DeleteFolder(path);
        return Ok();
    }

    /// <summary>Saves description.md; the body is the Markdown as text/plain.</summary>
    [HttpPut("description")]
    [Consumes("text/plain")]
    public IActionResult SaveDescription([FromQuery] string? path, [FromBody] string? markdown)
    {
        _library.SaveDescription(path, markdown);
        return Ok();
    }

    /// <summary>Saves description.meta and returns the topics as stored (lower case, no duplicates).</summary>
    [HttpPut("topics")]
    public IActionResult SaveTopics([FromQuery] string? path, [FromBody] TopicsRequest request)
    {
        var topics = _library.SetTopics(path, request.Topics);
        return Ok(new { topics });
    }

    /// <summary>Every topic in use, with the number of folders that have it.</summary>
    [HttpGet("/api/topics")]
    public IActionResult Topics()
    {
        return Ok(_library.RootExists ? _library.GetAllTopics() : []);
    }

    [HttpGet("/api/search")]
    public IActionResult Search([FromQuery] string? query)
    {
        return Ok(_library.RootExists ? _library.Search(query) : []);
    }
}
