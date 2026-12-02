using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Primitives;

namespace Bergdahl.PrintPad.WebApp.Services;

/// <summary>
/// The user-adjustable settings in printpad.json: the root folder (RootDirectory), the host names the app
/// answers to (AllowedHosts) and SolidCraft's command line tool (SolidCraftCli). printpad.json is loaded with
/// reloadOnChange, so saved values take effect at once.
/// </summary>
public class AppSettingsStore
{
    public const string FileName = "printpad.json";

    private readonly IConfiguration _configuration;
    private readonly string _filePath;
    private readonly object _lock = new();
    private Settings? _written;

    public record Settings(string? RootDirectory, string? AllowedHosts, string? SolidCraftCli);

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
                return _written ?? new Settings(_configuration["RootDirectory"], _configuration["AllowedHosts"], _configuration["SolidCraftCli"]);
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
            File.WriteAllText(_filePath, root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));

            _written = new Settings((string?)root["RootDirectory"], (string?)root["AllowedHosts"], (string?)root["SolidCraftCli"]);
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
