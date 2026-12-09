using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;

namespace Bergdahl.PrintPad.WebApp.Services;

/// <summary>
/// Turns designs into meshes with SolidCraft's command line tool: SolidCraft (.sc) files into GLB, so the folder page
/// can show them in 3D like STEP files, and .sc and STEP files into STL and 3MF for download. The tool is the one set
/// on the Settings page, else solidcraft-cli on the PATH. The meshes are kept in the model cache folder, one per file
/// and format, and made again when the file changes.
/// </summary>
public class SolidCraftConverter
{
    /// <summary>The longest one conversion may take before it is stopped.</summary>
    public static readonly TimeSpan Timeout = TimeSpan.FromMinutes(2);

    private readonly DesignLibrary _library;
    private readonly AppSettingsStore _settings;
    private readonly string _cacheDirectory;
    private readonly ILogger<SolidCraftConverter> _logger;
    // Two folder cards asking for the same file share one conversion
    private readonly ConcurrentDictionary<string, Lazy<Task<string>>> _running = new();
    // A folder with many .sc files starts at most this many conversions at once
    private readonly SemaphoreSlim _slots = new(2);

    public SolidCraftConverter(DesignLibrary library, AppSettingsStore settings, string cacheDirectory, ILogger<SolidCraftConverter> logger)
    {
        _library = library;
        _settings = settings;
        _cacheDirectory = cacheDirectory;
        _logger = logger;
    }

    /// <summary>The formats a design can be downloaded as, besides its own file.</summary>
    public static readonly IReadOnlyList<string> ExportFormats = ["stl", "3mf"];

    /// <summary>Whether a command line tool is set up, so meshes can be made.</summary>
    public bool IsAvailable => ResolveCli(_settings.Current.SolidCraftCli) != null;

    /// <summary>The full path of a GLB mesh of the .sc file at <paramref name="path"/>, converting it when needed.</summary>
    public Task<string> GetGlbAsync(string? path, CancellationToken ct = default) => GetMeshAsync(path, "glb", ct);

    /// <summary>
    /// The full path of the design at <paramref name="path"/> as a mesh file in <paramref name="format"/>, converting it
    /// when needed. GLB (for the 3D view) is made from .sc files only, since the browser reads STEP files itself; the
    /// <see cref="ExportFormats"/> are made from .sc and STEP files.
    /// </summary>
    public async Task<string> GetMeshAsync(string? path, string? format, CancellationToken ct = default)
    {
        format = format?.Trim().ToLowerInvariant() ?? string.Empty;
        if (format != "glb" && !ExportFormats.Contains(format)) throw DesignException.Invalid($"Unknown format: {format}");
        var file = _library.GetFile(path);
        var kind = DesignLibrary.ModelKind(file.Name);
        if (format == "glb" && kind != "sc") throw DesignException.Invalid("Only SolidCraft (.sc) files can be converted");
        if (kind == null) throw DesignException.Invalid("Only SolidCraft (.sc) and STEP files can be converted");

        var cli = ResolveCli(_settings.Current.SolidCraftCli)
                  ?? throw DesignException.NotFound("The SolidCraft command line tool was not found");

        // STL and 3MF follow the mesh quality setting; the 3D view's GLB always uses the standard quality
        var quality = format == "glb" ? null : AppSettingsStore.NormalizeMeshQuality(_settings.Current.MeshQuality);

        // One cache file per design file and format (the prefix), named after the version and quality it was made from
        var prefix = Hash(file.FullName);
        var target = Path.Combine(_cacheDirectory, $"{prefix}-{file.LastWriteTimeUtc.Ticks}-{file.Length}{(quality == null ? "" : "-" + quality)}.{format}");
        if (File.Exists(target)) return target;

        var task = _running.GetOrAdd(target, _ => new Lazy<Task<string>>(() => ConvertAsync(cli, file.FullName, target, prefix, format, quality))).Value;
        try
        {
            return await task.WaitAsync(ct);
        }
        finally
        {
            if (task.IsCompleted) _running.TryRemove(target, out _);
        }
    }

    private async Task<string> ConvertAsync(string cli, string source, string target, string prefix, string format, string? quality)
    {
        await _slots.WaitAsync();
        try
        {
            if (File.Exists(target)) return target;
            Directory.CreateDirectory(_cacheDirectory);
            // The tool picks the format from the extension, so the temporary file ends in it too
            var temp = Path.Combine(_cacheDirectory, $"{prefix}-{Guid.NewGuid():N}.tmp.{format}");
            try
            {
                await RunAsync(cli, source, temp, quality);
                if (!File.Exists(temp)) throw new InvalidOperationException("solidcraft-cli wrote no file");
                File.Move(temp, target, overwrite: true);
            }
            catch (Exception ex) when (ex is not DesignException)
            {
                _logger.LogWarning(ex, "Could not convert {Source} with {Cli}", source, cli);
                throw DesignException.Invalid("SolidCraft could not convert this file");
            }
            finally
            {
                if (File.Exists(temp)) File.Delete(temp);
            }

            RemoveOlderVersions(prefix, target, format);
            _logger.LogInformation("Converted {Source} to {Target}", source, target);
            return target;
        }
        finally
        {
            _slots.Release();
        }
    }

    private static async Task RunAsync(string cli, string source, string output, string? quality)
    {
        var start = new ProcessStartInfo(cli)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in new[] { "run", "--in", source, "--out", output, "--quiet" }) start.ArgumentList.Add(arg);
        if (quality != null)
        {
            start.ArgumentList.Add("--quality");
            start.ArgumentList.Add(quality);
        }

        using var process = Process.Start(start) ?? throw new InvalidOperationException($"Could not start {cli}");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(Timeout);
        try
        {
            await process.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            throw new TimeoutException($"solidcraft-cli took longer than {Timeout.TotalSeconds} seconds");
        }
        if (process.ExitCode != 0)
        {
            var message = (await stderr).Trim();
            if (message.Length == 0) message = (await stdout).Trim();
            throw new InvalidOperationException($"solidcraft-cli exited with {process.ExitCode}: {message}");
        }
    }

    public const string CliName = "solidcraft-cli";

    /// <summary>
    /// The command line tool to run: <paramref name="configured"/> when set and it exists, else solidcraft-cli
    /// found on the PATH. Null when there is none.
    /// </summary>
    public static string? ResolveCli(string? configured, string? pathVariable = null)
    {
        if (!string.IsNullOrWhiteSpace(configured)) return File.Exists(configured.Trim()) ? configured.Trim() : null;
        return FindOnPath(CliName, pathVariable ?? Environment.GetEnvironmentVariable("PATH"));
    }

    /// <summary>The full path of the program <paramref name="name"/> in one of the PATH folders, or null.</summary>
    public static string? FindOnPath(string name, string? pathVariable)
    {
        var names = OperatingSystem.IsWindows()
            ? (Environment.GetEnvironmentVariable("PATHEXT") ?? ".EXE;.CMD;.BAT")
                .Split(';', StringSplitOptions.RemoveEmptyEntries).Select(ext => name + ext).Prepend(name)
            : [name];
        foreach (var folder in (pathVariable ?? string.Empty).Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            foreach (var candidate in names)
            {
                try
                {
                    var full = Path.Combine(folder.Trim('"'), candidate);
                    if (File.Exists(full)) return full;
                }
                catch (ArgumentException)
                {
                    // A PATH entry with characters a path can't hold
                }
            }
        }
        return null;
    }

    /// <summary>Removes the meshes in this format made from earlier versions of the same design file.</summary>
    private void RemoveOlderVersions(string prefix, string keep, string format)
    {
        try
        {
            foreach (var old in Directory.EnumerateFiles(_cacheDirectory, $"{prefix}-*.{format}"))
            {
                if (!string.Equals(old, keep, StringComparison.OrdinalIgnoreCase) && !old.EndsWith($".tmp.{format}", StringComparison.OrdinalIgnoreCase))
                {
                    File.Delete(old);
                }
            }
        }
        catch (IOException ex)
        {
            _logger.LogDebug(ex, "Could not remove an old cached mesh");
        }
    }

    private static string Hash(string fullPath) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(fullPath.ToUpperInvariant())))[..32].ToLowerInvariant();
}
