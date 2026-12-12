using Bergdahl.PrintPad.WebApp.Logging;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Bergdahl.PrintPad.WebApp.Tests;

/// <summary>
/// The file logger must never take the app down when it can't write its log file.
/// </summary>
public class FileLoggerTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "printpad-log-" + Guid.NewGuid().ToString("N"));

    private FileLoggerOptions Options => new() { Directory = _dir, FileName = "test", DailyRolling = false };

    private string LogPath => Path.Combine(_dir, "test.log");

    [Fact]
    public void Writes_Log_Lines()
    {
        using (var provider = new FileLoggerProvider(new StaticOptionsMonitor(Options)))
        {
            provider.CreateLogger("Cat").LogInformation("hello");
        }

        Assert.Contains("hello", File.ReadAllText(LogPath));
    }

    [Fact]
    public void Log_File_That_Cannot_Be_Opened_Does_Not_Throw()
    {
        // A folder where the log file should be makes opening it fail on every platform.
        Directory.CreateDirectory(LogPath);

        using var provider = new FileLoggerProvider(new StaticOptionsMonitor(Options));
        var logger = provider.CreateLogger("Cat");

        var ex = Record.Exception(() =>
        {
            logger.LogCritical("first");
            logger.LogInformation("second");
        });
        Assert.Null(ex);
    }

    [Fact]
    public void Another_Writer_Can_Append_While_The_File_Is_Open()
    {
        using var provider = new FileLoggerProvider(new StaticOptionsMonitor(Options));
        provider.CreateLogger("Cat").LogInformation("from provider");

        // Like a second worker process during an IIS recycle.
        using (var other = new FileStream(LogPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
        using (var writer = new StreamWriter(other))
        {
            writer.WriteLine("from other");
        }

        provider.CreateLogger("Cat").LogInformation("again");

        using var reader = new StreamReader(new FileStream(LogPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite));
        var text = reader.ReadToEnd();
        Assert.Contains("from provider", text);
        Assert.Contains("from other", text);
        Assert.Contains("again", text);
    }

    public void Dispose()
    {
        try { Directory.Delete(_dir, recursive: true); } catch { /* ignore */ }
    }

    private sealed class StaticOptionsMonitor : IOptionsMonitor<FileLoggerOptions>
    {
        public StaticOptionsMonitor(FileLoggerOptions value) => CurrentValue = value;
        public FileLoggerOptions CurrentValue { get; }
        public FileLoggerOptions Get(string? name) => CurrentValue;
        public IDisposable? OnChange(Action<FileLoggerOptions, string?> listener) => null;
    }
}
