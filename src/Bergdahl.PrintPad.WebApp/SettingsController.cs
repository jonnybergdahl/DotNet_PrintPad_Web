using System.Text.Json;
using Bergdahl.PrintPad.WebApp.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bergdahl.PrintPad.WebApp;

[ApiController]
[Route("api/settings")]
public class SettingsController : ControllerBase
{
    private readonly AppSettingsStore _store;
    private readonly IWebHostEnvironment _environment;
    private readonly ILogger<SettingsController> _logger;

    public SettingsController(AppSettingsStore store, IWebHostEnvironment environment, ILogger<SettingsController> logger)
    {
        _store = store;
        _environment = environment;
        _logger = logger;
    }

    public class SettingsDto
    {
        public string? RootDirectory { get; set; }
        public string? AllowedHosts { get; set; }
        public string? SolidCraftCli { get; set; }
        public string? MeshQuality { get; set; }
    }

    [HttpGet]
    public IActionResult Get()
    {
        return Ok(SettingsResponse(_store.Current));
    }

    [HttpPost]
    public IActionResult Save([FromBody] SettingsDto input)
    {
        if (input == null) return BadRequest(new { error = "No settings provided" });

        var rootDirectory = input.RootDirectory?.Trim();
        var resolvedRoot = DesignLibrary.ResolveRoot(rootDirectory, _environment.ContentRootPath);
        if (!Directory.Exists(resolvedRoot))
        {
            return BadRequest(new { error = $"The folder {resolvedRoot} does not exist" });
        }

        // Refuse a value that would shut out the browser that is saving it
        var allowedHosts = input.AllowedHosts?.Trim();
        if (!AppSettingsStore.IsHostAllowed(allowedHosts, Request.Host.Host))
        {
            return BadRequest(new { error = $"Allowed hosts must include {Request.Host.Host}, the address you are using now" });
        }

        var solidCraftCli = input.SolidCraftCli?.Trim();
        if (!string.IsNullOrEmpty(solidCraftCli) && !System.IO.File.Exists(solidCraftCli))
        {
            return BadRequest(new { error = $"The file {solidCraftCli} does not exist" });
        }

        var meshQuality = input.MeshQuality?.Trim().ToLowerInvariant();
        if (!string.IsNullOrEmpty(meshQuality) && !AppSettingsStore.MeshQualities.Contains(meshQuality))
        {
            return BadRequest(new { error = $"Unknown mesh quality: {meshQuality}" });
        }

        try
        {
            var saved = _store.Save(new AppSettingsStore.Settings(rootDirectory, allowedHosts, solidCraftCli, meshQuality));
            _logger.LogInformation("Settings updated: RootDirectory={RootDirectory}, AllowedHosts={AllowedHosts}, SolidCraftCli={SolidCraftCli}, MeshQuality={MeshQuality}",
                saved.RootDirectory, saved.AllowedHosts, saved.SolidCraftCli, AppSettingsStore.NormalizeMeshQuality(saved.MeshQuality));
            return Ok(SettingsResponse(saved));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            _logger.LogError(ex, "Failed to save settings");
            return StatusCode(500, new { error = "Failed to save settings" });
        }
    }

    private object SettingsResponse(AppSettingsStore.Settings settings) => new
    {
        rootDirectory = settings.RootDirectory,
        allowedHosts = settings.AllowedHosts,
        solidCraftCli = settings.SolidCraftCli,
        meshQuality = AppSettingsStore.NormalizeMeshQuality(settings.MeshQuality),
        // The tool that is used: the setting, else solidcraft-cli on the PATH; null when there is none
        solidCraftCliPath = SolidCraftConverter.ResolveCli(settings.SolidCraftCli),
        // The folder the setting points at, as the server resolves it
        rootPath = DesignLibrary.ResolveRoot(settings.RootDirectory, _environment.ContentRootPath),
        defaultRootDirectory = DesignLibrary.DefaultRootDirectory,
    };
}
