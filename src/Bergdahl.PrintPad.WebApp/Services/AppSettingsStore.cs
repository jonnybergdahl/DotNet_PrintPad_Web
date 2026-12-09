using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Primitives;

namespace Bergdahl.PrintPad.WebApp.Services;

/// <summary>
/// The user-adjustable settings in printpad.json: the root folder (RootDirectory), the host names the app
/// answers to (AllowedHosts), SolidCraft's command line tool (SolidCraftCli) and how fine STL and 3MF downloads
/// are (MeshQuality). printpad.json is loaded with reloadOnChange, so saved values take effect at once.
/// </summary>
public class AppSettingsStore
{
    public const string FileName = "printpad.json";

    private readonly IConfiguration _configuration;
    private readonly string _filePath;
    private readonly object _lock = new();
    private Settings? _written;

    public record Settings(string? RootDirectory, string? AllowedHosts, string? SolidCraftCli, string? MeshQuality = null);

    /// <summary>
    /// How closely STL and 3MF downloads follow curved faces, as solidcraft-cli's --quality: a chord of 2e-4, 5e-5 or
    /// 1e-5 of the model's size. The first is the default.
    /// </summary>
    public static readonly IReadOnlyList<string> MeshQualities = ["standard", "fine", "finest"];

    /// <summary>A MeshQuality value as one of <see cref="MeshQualities"/>; blank or unknown values are the default.</summary>
    public static string NormalizeMeshQuality(string? value)
    {
        var quality = value?.Trim().ToLowerInvariant();
        return quality != null && MeshQualities.Contains(quality) ? quality : MeshQualities[0];
    }

    public AppSettingsStore(IConfiguration configuration, string filePath)
    {
        _configuration = configuration;
        _filePath = filePath;
        ChangeToken.OnChange(configuration.GetReloadToken, () => { lock (_lock) { _written = null; } });
    }

    public Settings Current
    {
        get
        {
            lock (_lock)
            {
                return _written ?? new Settings(_configuration["RootDirectory"], _configuration["AllowedHosts"], _configuration["SolidCraftCli"], _configuration["MeshQuality"]);
            }
        }
    }

    /// <summary>Writes the settings; a blank value removes it, so the default is used.</summary>
    public Settings Save(Settings settings)
    {
        lock (_lock)
        {
            JsonObject root;
            if (File.Exists(_filePath))
            {
                root = JsonNode.Parse(File.ReadAllText(_filePath)) as JsonObject
                       ?? throw new JsonException($"{FileName} is not a JSON object");
            }
            else
            {
                root = new JsonObject();
            }

            SetOrRemove(root, "RootDirectory", settings.RootDirectory);
            SetOrRemove(root, "AllowedHosts", settings.AllowedHosts);
            SetOrRemove(root, "SolidCraftCli", settings.SolidCraftCli);
            // The default quality isn't written, like the other defaults
            var quality = NormalizeMeshQuality(settings.MeshQuality);
            SetOrRemove(root, "MeshQuality", quality == MeshQualities[0] ? null : quality);
            File.WriteAllText(_filePath, root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));

            _written = new Settings((string?)root["RootDirectory"], (string?)root["AllowedHosts"], (string?)root["SolidCraftCli"], (string?)root["MeshQuality"]);
            return _written;
        }
    }

    private static void SetOrRemove(JsonObject obj, string key, string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) obj.Remove(key);
        else obj[key] = value.Trim();
    }

    /// <summary>
    /// Whether <paramref name="host"/> (without port) is allowed by an AllowedHosts value, using the same rules as
    /// ASP.NET Core's host filtering: entries separated by semicolons, "*" allows all, "*.example.com" allows
    /// subdomains, and an empty value allows all.
    /// </summary>
    public static bool IsHostAllowed(string? allowedHosts, string host)
    {
        var entries = (allowedHosts ?? string.Empty).Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (entries.Length == 0) return true;
        foreach (var entry in entries)
        {
            if (entry == "*") return true;
            var pattern = entry.StartsWith('[') ? entry : entry.Split(':')[0]; // ports are ignored
            if (pattern.StartsWith("*.", StringComparison.Ordinal))
            {
                var suffix = pattern[1..];
                if (host.EndsWith(suffix, StringComparison.OrdinalIgnoreCase) && host.Length > suffix.Length) return true;
            }
            else if (string.Equals(pattern, host, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }
}
