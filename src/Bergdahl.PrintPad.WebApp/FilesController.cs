using Bergdahl.PrintPad.WebApp.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.StaticFiles;

namespace Bergdahl.PrintPad.WebApp;

/// <summary>Files in the design folders: open, download, thumbnails, upload, rename and delete.</summary>
[ApiController]
[Route("api/files")]
public class FilesController : ControllerBase
{
    /// <summary>Types a browser may show in a tab; everything else is downloaded, so no uploaded page runs as this site.</summary>
    private static readonly HashSet<string> InlineTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/svg+xml",
        "application/pdf", "text/plain",
    };

    private static readonly FileExtensionContentTypeProvider ContentTypes = CreateContentTypes();

    private readonly DesignLibrary _library;
    private readonly SolidCraftConverter _converter;
    private readonly AppSettingsStore _settings;

    public FilesController(DesignLibrary library, SolidCraftConverter converter, AppSettingsStore settings)
    {
        _library = library;
        _converter = converter;
        _settings = settings;
    }

    public class RenameRequest
    {
        public string? Path { get; set; }
        public string? Name { get; set; }
    }

    private static FileExtensionContentTypeProvider CreateContentTypes()
    {
        var provider = new FileExtensionContentTypeProvider();
        provider.Mappings[".md"] = "text/plain";
        provider.Mappings[".step"] = "model/step";
        provider.Mappings[".stp"] = "model/step";
        provider.Mappings[".stl"] = "model/stl";
        provider.Mappings[".3mf"] = "model/3mf";
        provider.Mappings[".gcode"] = "text/plain";
        return provider;
    }

    private static string ContentTypeFor(string name) =>
        ContentTypes.TryGetContentType(name, out var type) ? type : "application/octet-stream";

    /// <summary>
    /// The file itself. Images, PDFs and text open in the browser; other types are downloaded.
    /// The viewer fetches STEP files from here too.
    /// </summary>
    [HttpGet("raw")]
    public IActionResult Raw([FromQuery] string? path)
    {
        var file = _library.GetFile(path);
        var type = ContentTypeFor(file.Name);
        Response.Headers.XContentTypeOptions = "nosniff";
        Response.Headers.CacheControl = "no-cache";
        if (!InlineTypes.Contains(type))
        {
            return PhysicalFile(file.FullName, type, file.Name, enableRangeProcessing: true);
        }
        if (type == "image/svg+xml")
        {
            // An SVG opened on its own could run scripts as this site
            Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
        }
        return PhysicalFile(file.FullName, type, enableRangeProcessing: true);
    }

    [HttpGet("download")]
    public IActionResult Download([FromQuery] string? path)
    {
        var file = _library.GetFile(path);
        Response.Headers.XContentTypeOptions = "nosniff";
        return PhysicalFile(file.FullName, ContentTypeFor(file.Name), file.Name, enableRangeProcessing: true);
    }

    /// <summary>The thumbnail stored in a SolidCraft (.sc) file.</summary>
    [HttpGet("thumbnail")]
    public IActionResult Thumbnail([FromQuery] string? path)
    {
        var png = _library.GetScThumbnail(path);
        if (png == null) return NotFound(new { error = "This file has no thumbnail" });
        Response.Headers.CacheControl = "no-cache";
        return File(png, "image/png");
    }

    /// <summary>
    /// A SolidCraft (.sc) file as a GLB mesh, made with solidcraft-cli, for the 3D view. 404 when no
    /// solidcraft-cli is set up; the folder page then shows the thumbnail instead.
    /// </summary>
    [HttpGet("model")]
    public async Task<IActionResult> Model([FromQuery] string? path, CancellationToken ct)
    {
        var glb = await _converter.GetGlbAsync(path, ct);
        Response.Headers.CacheControl = "no-cache";
        return PhysicalFile(glb, "model/gltf-binary");
    }

    /// <summary>The formats designs can be downloaded as; none when no solidcraft-cli is set up.</summary>
    [HttpGet("export-formats")]
    public IActionResult ExportFormats() => Ok(new
    {
        formats = _converter.IsAvailable ? SolidCraftConverter.ExportFormats : [],
        // Also used by the page when it makes STL and 3MF files from STEP files itself, without the tool
        meshQuality = AppSettingsStore.NormalizeMeshQuality(_settings.Current.MeshQuality),
    });

    /// <summary>A SolidCraft (.sc) or STEP file as an STL or 3MF download, made with solidcraft-cli.</summary>
    [HttpGet("export")]
    public async Task<IActionResult> Export([FromQuery] string? path, [FromQuery] string? format, CancellationToken ct)
    {
        var mesh = await _converter.GetMeshAsync(path, format, ct);
        var name = Path.ChangeExtension(_library.GetFile(path).Name, Path.GetExtension(mesh));
        Response.Headers.XContentTypeOptions = "nosniff";
        return PhysicalFile(mesh, ContentTypeFor(name), name);
    }

    /// <summary>
    /// Uploads one or more files (multipart field "files") into a folder. Without overwrite=true, nothing is
    /// stored when any of the names is taken; the 409 answer lists them.
    /// </summary>
    [HttpPost("upload")]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = long.MaxValue, ValueLengthLimit = int.MaxValue)]
    public async Task<IActionResult> Upload([FromQuery] string? folder, [FromQuery] bool overwrite, CancellationToken ct)
    {
        if (!Request.HasFormContentType) return BadRequest(new { error = "Send the files as multipart/form-data" });
        var form = await Request.ReadFormAsync(ct);
        var files = form.Files;
        if (files.Count == 0) return BadRequest(new { error = "No files were sent" });

        // Check every name before storing anything
        var names = files.Select(f => DesignLibrary.ValidateName(Path.GetFileName(f.FileName.Replace('\\', '/')))).ToList();
        if (names.Distinct(StringComparer.OrdinalIgnoreCase).Count() != names.Count)
        {
            return BadRequest(new { error = "Two of the files have the same name" });
        }
        if (!overwrite)
        {
            var existing = names.Where(n => _library.FileExists(folder, n)).ToList();
            if (existing.Count > 0)
            {
                return Conflict(new { error = $"Already in this folder: {string.Join(", ", existing)}", existing });
            }
        }

        var saved = new List<string>();
        foreach (var file in files)
        {
            await using var stream = file.OpenReadStream();
            saved.Add(await _library.SaveFileAsync(folder, file.FileName, stream, overwrite, ct));
        }
        return Ok(new { paths = saved });
    }

    [HttpPost("rename")]
    public IActionResult Rename([FromBody] RenameRequest request)
    {
        var path = _library.RenameFile(request.Path, request.Name);
        return Ok(new { path });
    }

    [HttpDelete]
    public IActionResult Delete([FromQuery] string? path)
    {
        _library.DeleteFile(path);
        return Ok();
    }
}
