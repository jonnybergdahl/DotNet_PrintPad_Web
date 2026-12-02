using System.IO.Compression;
using System.Net.Http.Json;
using Bergdahl.PrintPad.WebApp.Auth;
using Bergdahl.PrintPad.WebApp.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Configuration.Json;
using Microsoft.Extensions.DependencyInjection;

namespace Bergdahl.PrintPad.WebApp.Tests;

/// <summary>
/// The full web app running in memory, with the designs, keys, settings and the auth file in a temp folder.
/// </summary>
public sealed class TestApp : IDisposable
{
    public const string Username = "tester";
    public const string Password = "secret-password";

    public string Root { get; } = Path.Combine(Path.GetTempPath(), "PrintPad_AppTest_" + Guid.NewGuid().ToString("N"));
    public string DesignsPath => Path.Combine(Root, "Designs");
    public string AuthFilePath => Path.Combine(Root, CredentialStore.FileName);
    public string SettingsFilePath => Path.Combine(Root, AppSettingsStore.FileName);
    public string ModelCachePath => Path.Combine(Root, "ModelCache");
    public WebApplicationFactory<Program> Factory { get; }

    public TestApp()
    {
        Directory.CreateDirectory(DesignsPath);
        Factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            // Read before the app is built, so it has to be a host setting
            builder.UseSetting("DataProtectionKeysDirectory", Path.Combine(Root, "Keys"));
            builder.UseSetting("ModelCacheDirectory", ModelCachePath);
            builder.ConfigureAppConfiguration((_, config) =>
            {
                // Never read a real account or settings from the project folder
                foreach (var name in new[] { CredentialStore.FileName, AppSettingsStore.FileName })
                {
                    var source = config.Sources.OfType<JsonConfigurationSource>().FirstOrDefault(s => s.Path == name);
                    if (source != null) config.Sources.Remove(source);
                }
                config.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["RootDirectory"] = DesignsPath,
                    ["AllowedHosts"] = "*",
                });
            });
            builder.ConfigureTestServices(services =>
            {
                services.AddSingleton(sp => new CredentialStore(sp.GetRequiredService<IConfiguration>(), AuthFilePath));
                services.AddSingleton(sp => new AppSettingsStore(sp.GetRequiredService<IConfiguration>(), SettingsFilePath));
            });
        });
    }

    public CredentialStore Credentials => Factory.Services.GetRequiredService<CredentialStore>();
    public DesignLibrary Library => Factory.Services.GetRequiredService<DesignLibrary>();

    public HttpClient CreateClient() =>
        Factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

    /// <summary>A client signed in to a freshly created account.</summary>
    public async Task<HttpClient> CreateSignedInClientAsync()
    {
        if (!Credentials.IsConfigured) Credentials.SetCredentials(Username, Password);
        var client = CreateClient();
        var res = await client.PostAsJsonAsync("/api/auth/login", new { username = Username, password = Password });
        res.EnsureSuccessStatusCode();
        return client;
    }

    /// <summary>Creates a file below the designs folder (folders included) and returns its full path.</summary>
    public string WriteFile(string relativePath, string content = "")
    {
        var full = Path.Combine(DesignsPath, relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, content);
        return full;
    }

    /// <summary>A minimal SolidCraft file: a zip, optionally with a thumbnail.</summary>
    public string WriteScFile(string relativePath, byte[]? thumbnail)
    {
        var full = Path.Combine(DesignsPath, relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        using var zip = ZipFile.Open(full, ZipArchiveMode.Create);
        using (var writer = new StreamWriter(zip.CreateEntry("document.json").Open()))
        {
            writer.Write("{}");
        }
        if (thumbnail != null)
        {
            using var stream = zip.CreateEntry(DesignLibrary.ScThumbnailEntry).Open();
            stream.Write(thumbnail);
        }
        return full;
    }

    /// <summary>
    /// A stand-in for solidcraft-cli (a shell script, so not on Windows): it writes "GLB:" and the input path to
    /// the --out file, and a line to <paramref name="log"/> for every run. Exits with 3 for inputs named bad*.
    /// </summary>
    public string WriteFakeSolidCraftCli(string log)
    {
        var path = Path.Combine(Root, "fake-solidcraft-cli");
        File.WriteAllText(path, $"""
            #!/bin/sh
            echo "$@" >> '{log}'
            case "$(basename "$3")" in bad*) echo "broken design" >&2; exit 3;; esac
            printf '%s:%s' "$(echo "$5" | sed 's/.*[.]//')" "$3" > "$5"
            """.Replace("\r", ""));
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    public void Dispose()
    {
        Factory.Dispose();
        if (Directory.Exists(Root)) Directory.Delete(Root, true);
    }
}
