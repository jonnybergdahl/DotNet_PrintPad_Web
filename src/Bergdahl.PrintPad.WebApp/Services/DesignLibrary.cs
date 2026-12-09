using System.Globalization;
using System.IO.Compression;
using System.Text;
using Bergdahl.PrintPad.WebApp.Models;

namespace Bergdahl.PrintPad.WebApp.Services;

/// <summary>
/// The design folders on disk, shared by the REST API and the MCP tools.
///
/// Every folder below the root folder is a node in the tree. A folder can hold:
/// <list type="bullet">
/// <item><c>description.md</c>: the folder's documentation (Markdown).</item>
/// <item><c>description.meta</c>: the folder's topics, separated by commas or line breaks.</item>
/// <item>Model files: <c>*.step</c> / <c>*.stp</c> (STEP geometry) and <c>*.sc</c> (SolidCraft designs).</item>
/// <item>Any other files (<c>*.f3d</c>, <c>*.pdf</c>, <c>*.3mf</c>, …).</item>
/// </list>
/// Paths are relative to the root folder and use forward slashes; "" is the root folder itself.
/// Names starting with a dot are hidden and can't be reached.
/// </summary>
public class DesignLibrary
{
    public const string DescriptionFileName = "description.md";
    public const string MetaFileName = "description.meta";
    public const string DefaultRootDirectory = "Designs";
    /// <summary>The PNG a SolidCraft (.sc) file keeps in its zip container.</summary>
    public const string ScThumbnailEntry = "cache/thumbnail.png";

    private const int MaxDepth = 64;
    private const int SnippetRadius = 60;

    private static readonly HashSet<string> StepExtensions = new(StringComparer.OrdinalIgnoreCase) { ".step", ".stp" };
    private static readonly HashSet<string> ScExtensions = new(StringComparer.OrdinalIgnoreCase) { ".sc" };

    /// <summary>System folders that NAS boxes and OSes leave in shares.</summary>
    private static readonly HashSet<string> IgnoredNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "@eaDir", "#recycle", "#snapshot", "$RECYCLE.BIN", "System Volume Information", "Thumbs.db", "desktop.ini",
    };

    /// <summary>Natural order: "Part 2" before "Part 10".</summary>
    public static readonly StringComparer NameComparer =
        StringComparer.Create(CultureInfo.InvariantCulture, CompareOptions.IgnoreCase | CompareOptions.NumericOrdering);

    private readonly AppSettingsStore _settings;
    private readonly IWebHostEnvironment _environment;
    private readonly ILogger<DesignLibrary> _logger;

    public DesignLibrary(AppSettingsStore settings, IWebHostEnvironment environment, ILogger<DesignLibrary> logger)
    {
        _settings = settings;
        _environment = environment;
        _logger = logger;
    }

    // ---------------------------------------------------------------------
    // Root folder
    // ---------------------------------------------------------------------

    /// <summary>The root folder as set in printpad.json (RootDirectory), resolved against the content root.</summary>
    public string RootPath => ResolveRoot(_settings.Current.RootDirectory, _environment.ContentRootPath);

    public static string ResolveRoot(string? configured, string contentRoot)
    {
        var value = string.IsNullOrWhiteSpace(configured) ? DefaultRootDirectory : configured.Trim();
        var full = Path.GetFullPath(Path.IsPathRooted(value) ? value : Path.Combine(contentRoot, value));
        return Path.TrimEndingDirectorySeparator(full);
    }

    public bool RootExists => Directory.Exists(RootPath);

    /// <summary>The root folder's own name, shown as the heading of the root page.</summary>
    public string RootName
    {
        get
        {
            var name = Path.GetFileName(RootPath);
            return string.IsNullOrEmpty(name) ? RootPath : name;
        }
    }

    private void EnsureRoot()
    {
        if (!RootExists)
        {
            throw DesignException.NotFound($"The root folder {RootPath} does not exist. Change it on the Settings page.");
        }
    }

    // ---------------------------------------------------------------------
    // Paths and names
    // ---------------------------------------------------------------------

    /// <summary>Trims and turns backslashes into slashes; "/" and "" are the root.</summary>
    public static string NormalizePath(string? path)
    {
        return (path ?? string.Empty).Trim().Replace('\\', '/').Trim('/');
    }

    private string ToFullPath(string? path)
    {
        EnsureRoot();
        var rel = NormalizePath(path);
        var root = RootPath;
        if (rel.Length == 0) return root;

        foreach (var segment in rel.Split('/'))
        {
            if (segment.Length == 0 || segment == "." || segment == ".." || segment.StartsWith('.') || IgnoredNames.Contains(segment))
            {
                throw DesignException.Invalid($"Invalid path: {rel}");
            }
        }

        var full = Path.GetFullPath(Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar)));
        if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal))
        {
            throw DesignException.Invalid($"Invalid path: {rel}");
        }
        return full;
    }

    private string ToRelativePath(string fullPath)
    {
        return Path.GetRelativePath(RootPath, fullPath).Replace(Path.DirectorySeparatorChar, '/') switch
        {
            "." => string.Empty,
            var rel => rel,
        };
    }

    private string FolderFullPath(string? path)
    {
        var full = ToFullPath(path);
        if (!Directory.Exists(full)) throw DesignException.NotFound($"Folder not found: {NormalizePath(path)}");
        return full;
    }

    private string FileFullPath(string? path)
    {
        if (NormalizePath(path).Length == 0) throw DesignException.Invalid("A file path is required");
        var full = ToFullPath(path);
        if (!File.Exists(full)) throw DesignException.NotFound($"File not found: {NormalizePath(path)}");
        return full;
    }

    /// <summary>Checks a single file or folder name and returns it trimmed.</summary>
    public static string ValidateName(string? name)
    {
        var trimmed = (name ?? string.Empty).Trim();
        if (trimmed.Length == 0) throw DesignException.Invalid("A name is required");
        if (trimmed.Length > 255) throw DesignException.Invalid("The name is too long");
        if (trimmed == "." || trimmed == "..") throw DesignException.Invalid("Invalid name");
        if (trimmed.StartsWith('.')) throw DesignException.Invalid("Names can't start with a dot");
        if (trimmed.EndsWith('.')) throw DesignException.Invalid("Names can't end with a dot");
        if (trimmed.IndexOfAny(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) >= 0 || trimmed.Any(char.IsControl))
        {
            throw DesignException.Invalid("Names can't contain / \\ : * ? \" < > |");
        }
        if (IgnoredNames.Contains(trimmed)) throw DesignException.Invalid("That name is reserved");
        return trimmed;
    }

    private static bool IsVisible(string name) => !name.StartsWith('.') && !IgnoredNames.Contains(name);

    private static IEnumerable<DirectoryInfo> VisibleFolders(DirectoryInfo dir)
    {
        return dir.EnumerateDirectories()
            .Where(d => IsVisible(d.Name) && (d.Attributes & (FileAttributes.Hidden | FileAttributes.System)) == 0)
            .OrderBy(d => d.Name, NameComparer);
    }

    private static IEnumerable<FileInfo> VisibleFiles(DirectoryInfo dir)
    {
        return dir.EnumerateFiles()
            .Where(f => IsVisible(f.Name) && (f.Attributes & (FileAttributes.Hidden | FileAttributes.System)) == 0)
            .OrderBy(f => f.Name, NameComparer);
    }

    /// <summary>"step", "sc", or null for files that aren't models.</summary>
    public static string? ModelKind(string fileName)
    {
        var ext = Path.GetExtension(fileName);
        if (StepExtensions.Contains(ext)) return "step";
        if (ScExtensions.Contains(ext)) return "sc";
        return null;
    }

    private static bool IsDescriptionFile(string name) =>
        name.Equals(DescriptionFileName, StringComparison.OrdinalIgnoreCase) ||
        name.Equals(MetaFileName, StringComparison.OrdinalIgnoreCase);

    /// <summary>The file in <paramref name="dir"/> with this name in any case, or null.</summary>
    private static string? FindFile(string dir, string name)
    {
        var exact = Path.Combine(dir, name);
        if (File.Exists(exact) && Path.GetFileName(exact) == name) return exact;
        return Directory.EnumerateFiles(dir)
            .FirstOrDefault(f => string.Equals(Path.GetFileName(f), name, StringComparison.OrdinalIgnoreCase));
    }

    private static bool HasModels(DirectoryInfo dir)
    {
        try
        {
            return dir.EnumerateFiles().Any(f => IsVisible(f.Name) && ModelKind(f.Name) != null);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    // ---------------------------------------------------------------------
    // Topics (description.meta)
    // ---------------------------------------------------------------------

    /// <summary>Lower case, single spaces, no commas.</summary>
    public static string NormalizeTopic(string? topic)
    {
        var parts = (topic ?? string.Empty).Replace(',', ' ').Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        return string.Join(' ', parts).ToLowerInvariant();
    }

    public static IReadOnlyList<string> NormalizeTopics(IEnumerable<string?>? topics)
    {
        var result = new List<string>();
        foreach (var topic in topics ?? [])
        {
            // A single entry may itself be a comma separated list
            foreach (var part in (topic ?? string.Empty).Split([',', ';', '\n', '\r'], StringSplitOptions.RemoveEmptyEntries))
            {
                var normalized = NormalizeTopic(part);
                if (normalized.Length > 0 && !result.Contains(normalized)) result.Add(normalized);
            }
        }
        return result;
    }

    private static IReadOnlyList<string> ReadTopics(string folderFullPath)
    {
        try
        {
            var meta = FindFile(folderFullPath, MetaFileName);
            return meta == null ? [] : NormalizeTopics([File.ReadAllText(meta)]);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return [];
        }
    }

    public IReadOnlyList<string> GetTopics(string? path) => ReadTopics(FolderFullPath(path));

    /// <summary>Writes description.meta (comma separated); no topics removes the file.</summary>
    public IReadOnlyList<string> SetTopics(string? path, IEnumerable<string?>? topics)
    {
        var full = FolderFullPath(path);
        var normalized = NormalizeTopics(topics);
        var existing = FindFile(full, MetaFileName);
        if (normalized.Count == 0)
        {
            if (existing != null) File.Delete(existing);
        }
        else
        {
            WriteText(existing ?? Path.Combine(full, MetaFileName), string.Join(", ", normalized) + Environment.NewLine);
        }
        _logger.LogInformation("Topics of {Path} set to {Topics}", NormalizePath(path), string.Join(", ", normalized));
        return normalized;
    }

    /// <summary>Every topic in use, with the number of folders that have it.</summary>
    public IReadOnlyList<TopicCount> GetAllTopics()
    {
        EnsureRoot();
        var counts = new Dictionary<string, int>();
        foreach (var dir in AllFolders())
        {
            foreach (var topic in ReadTopics(dir.FullName))
            {
                counts[topic] = counts.GetValueOrDefault(topic) + 1;
            }
        }
        return counts.Select(kv => new TopicCount(kv.Key, kv.Value)).OrderBy(t => t.Topic, NameComparer).ToList();
    }

    // ---------------------------------------------------------------------
    // Tree and folders
    // ---------------------------------------------------------------------

    /// <summary>The whole folder tree, starting at the root folder.</summary>
    public FolderNode GetTree()
    {
        EnsureRoot();
        var root = new DirectoryInfo(RootPath);
        return new FolderNode(RootName, string.Empty, ReadTopics(root.FullName), HasModels(root), BuildChildren(root, 0));
    }

    private List<FolderNode> BuildChildren(DirectoryInfo dir, int depth)
    {
        if (depth >= MaxDepth) return [];
        try
        {
            return VisibleFolders(dir)
                .Select(child => new FolderNode(child.Name, ToRelativePath(child.FullName), ReadTopics(child.FullName),
                    HasModels(child), BuildChildren(child, depth + 1)))
                .ToList();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            _logger.LogWarning(ex, "Could not read folder {Folder}", dir.FullName);
            return [];
        }
    }

    /// <summary>All visible folders below the root folder, the root itself included.</summary>
    private IEnumerable<DirectoryInfo> AllFolders()
    {
        var stack = new Stack<(DirectoryInfo Dir, int Depth)>();
        stack.Push((new DirectoryInfo(RootPath), 0));
        while (stack.Count > 0)
        {
            var (dir, depth) = stack.Pop();
            yield return dir;
            if (depth >= MaxDepth) continue;
            List<DirectoryInfo> children;
            try
            {
                children = VisibleFolders(dir).ToList();
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                continue;
            }
            for (var i = children.Count - 1; i >= 0; i--) stack.Push((children[i], depth + 1));
        }
    }

    public FolderDetails GetFolder(string? path)
    {
        var full = FolderFullPath(path);
        var dir = new DirectoryInfo(full);
        var rel = ToRelativePath(full);

        var descriptionFile = FindFile(full, DescriptionFileName);
        var description = descriptionFile != null ? File.ReadAllText(descriptionFile) : null;

        var models = new List<ModelEntry>();
        var files = new List<FileEntry>();
        foreach (var file in VisibleFiles(dir))
        {
            if (IsDescriptionFile(file.Name)) continue;
            var filePath = ToRelativePath(file.FullName);
            var kind = ModelKind(file.Name);
            if (kind != null) models.Add(new ModelEntry(file.Name, filePath, kind, file.Length, file.LastWriteTimeUtc));
            files.Add(new FileEntry(file.Name, filePath, file.Length, file.LastWriteTimeUtc));
        }

        var folders = VisibleFolders(dir)
            .Select(d => new SubfolderEntry(d.Name, ToRelativePath(d.FullName), ReadTopics(d.FullName), HasModels(d)))
            .ToList();

        return new FolderDetails(rel.Length == 0 ? RootName : dir.Name, rel, ReadTopics(full), description, models, files, folders);
    }

    public string? GetDescription(string? path)
    {
        var file = FindFile(FolderFullPath(path), DescriptionFileName);
        return file != null ? File.ReadAllText(file) : null;
    }

    public void SaveDescription(string? path, string? markdown)
    {
        var full = FolderFullPath(path);
        var file = FindFile(full, DescriptionFileName) ?? Path.Combine(full, DescriptionFileName);
        WriteText(file, markdown ?? string.Empty);
        _logger.LogInformation("Description of {Path} saved", NormalizePath(path));
    }

    /// <summary>Creates a folder and returns its path.</summary>
    public string CreateFolder(string? parentPath, string? name)
    {
        var parent = FolderFullPath(parentPath);
        var validName = ValidateName(name);
        var full = Path.Combine(parent, validName);
        if (Directory.Exists(full) || File.Exists(full)) throw DesignException.Conflict($"\"{validName}\" already exists");
        Directory.CreateDirectory(full);
        var rel = ToRelativePath(full);
        _logger.LogInformation("Folder {Path} created", rel);
        return rel;
    }

    /// <summary>Renames a folder (not the root) and returns its new path.</summary>
    public string RenameFolder(string? path, string? newName)
    {
        if (NormalizePath(path).Length == 0) throw DesignException.Invalid("The root folder can't be renamed here; change it on the Settings page");
        var full = FolderFullPath(path);
        var validName = ValidateName(newName);
        var target = Path.Combine(Path.GetDirectoryName(full)!, validName);
        MoveDirectory(full, target, validName);
        var rel = ToRelativePath(target);
        _logger.LogInformation("Folder {Old} renamed to {New}", NormalizePath(path), rel);
        return rel;
    }

    /// <summary>Moves a folder into another folder and returns its new path.</summary>
    public string MoveFolder(string? path, string? destinationPath)
    {
        if (NormalizePath(path).Length == 0) throw DesignException.Invalid("The root folder can't be moved");
        var full = FolderFullPath(path);
        var destination = FolderFullPath(destinationPath);
        if (destination == full || destination.StartsWith(full + Path.DirectorySeparatorChar, StringComparison.Ordinal))
        {
            throw DesignException.Invalid("A folder can't be moved into itself");
        }
        var name = Path.GetFileName(full);
        var target = Path.Combine(destination, name);
        if (target == full) return ToRelativePath(full);
        MoveDirectory(full, target, name);
        var rel = ToRelativePath(target);
        _logger.LogInformation("Folder {Old} moved to {New}", NormalizePath(path), rel);
        return rel;
    }

    private static void MoveDirectory(string source, string target, string name)
    {
        var caseOnly = string.Equals(source, target, StringComparison.OrdinalIgnoreCase) && source != target;
        if (!caseOnly && (Directory.Exists(target) || File.Exists(target)))
        {
            throw DesignException.Conflict($"\"{name}\" already exists");
        }
        if (caseOnly)
        {
            // Case-insensitive file systems need a detour for a change in case only
            var temp = source + ".rename-" + Guid.NewGuid().ToString("N")[..8];
            Directory.Move(source, temp);
            Directory.Move(temp, target);
        }
        else
        {
            Directory.Move(source, target);
        }
    }

    /// <summary>Deletes a folder and everything in it (not the root).</summary>
    public void DeleteFolder(string? path)
    {
        if (NormalizePath(path).Length == 0) throw DesignException.Invalid("The root folder can't be deleted");
        var full = FolderFullPath(path);
        Directory.Delete(full, recursive: true);
        _logger.LogInformation("Folder {Path} deleted", NormalizePath(path));
    }

    // ---------------------------------------------------------------------
    // Files
    // ---------------------------------------------------------------------

    public FileInfo GetFile(string? path) => new(FileFullPath(path));

    public bool FileExists(string? folderPath, string fileName)
    {
        var full = Path.Combine(FolderFullPath(folderPath), ValidateName(Path.GetFileName(fileName)));
        return File.Exists(full) || Directory.Exists(full);
    }

    /// <summary>
    /// Stores an uploaded file in a folder and returns its path. Written to a temporary file first, so a broken
    /// upload never leaves half a file behind or destroys the one it replaces.
    /// </summary>
    public async Task<string> SaveFileAsync(string? folderPath, string? fileName, Stream content, bool overwrite, CancellationToken ct = default)
    {
        var folder = FolderFullPath(folderPath);
        var name = ValidateName(Path.GetFileName((fileName ?? string.Empty).Replace('\\', '/')));
        var target = Path.Combine(folder, name);
        if (Directory.Exists(target)) throw DesignException.Conflict($"A folder named \"{name}\" already exists");
        if (File.Exists(target) && !overwrite) throw DesignException.Conflict($"\"{name}\" already exists");

        var temp = Path.Combine(folder, $".upload-{Guid.NewGuid():N}.tmp");
        try
        {
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                await content.CopyToAsync(output, ct);
            }
            File.Move(temp, target, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }

        var rel = ToRelativePath(target);
        _logger.LogInformation("File {Path} uploaded", rel);
        return rel;
    }

    /// <summary>Renames a file in its folder and returns its new path.</summary>
    public string RenameFile(string? path, string? newName)
    {
        var full = FileFullPath(path);
        var validName = ValidateName(newName);
        var target = Path.Combine(Path.GetDirectoryName(full)!, validName);
        var caseOnly = string.Equals(full, target, StringComparison.OrdinalIgnoreCase) && full != target;
        if (target == full) return ToRelativePath(full);
        if (!caseOnly && (File.Exists(target) || Directory.Exists(target)))
        {
            throw DesignException.Conflict($"\"{validName}\" already exists");
        }
        File.Move(full, target);
        var rel = ToRelativePath(target);
        _logger.LogInformation("File {Old} renamed to {New}", NormalizePath(path), rel);
        return rel;
    }

    public void DeleteFile(string? path)
    {
        var full = FileFullPath(path);
        File.Delete(full);
        _logger.LogInformation("File {Path} deleted", NormalizePath(path));
    }

    /// <summary>The thumbnail PNG inside a SolidCraft (.sc) file, or null when it has none.</summary>
    public byte[]? GetScThumbnail(string? path)
    {
        var full = FileFullPath(path);
        if (ModelKind(full) != "sc") throw DesignException.Invalid("Only SolidCraft (.sc) files have a thumbnail");
        try
        {
            using var zip = ZipFile.OpenRead(full);
            var entry = zip.GetEntry(ScThumbnailEntry);
            if (entry == null) return null;
            using var stream = entry.Open();
            using var memory = new MemoryStream();
            stream.CopyTo(memory);
            return memory.ToArray();
        }
        catch (InvalidDataException)
        {
            return null;
        }
    }

    // ---------------------------------------------------------------------
    // Search
    // ---------------------------------------------------------------------

    /// <summary>
    /// Folders whose name, topics, file names or description contain all the words in the query (case-insensitive).
    /// Name matches come first, then topic matches, then file name matches, then description matches.
    /// A result lists the files whose names matched.
    /// </summary>
    public IReadOnlyList<SearchResult> Search(string? query, int max = 50)
    {
        EnsureRoot();
        var terms = (query ?? string.Empty).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        if (terms.Length == 0) return [];

        var hits = new List<(int Rank, SearchResult Result)>();
        foreach (var dir in AllFolders())
        {
            var rel = ToRelativePath(dir.FullName);
            var name = rel.Length == 0 ? RootName : dir.Name;
            var topics = ReadTopics(dir.FullName);
            string? description = null;
            var descriptionFile = FindFile(dir.FullName, DescriptionFileName);
            if (descriptionFile != null)
            {
                try { description = File.ReadAllText(descriptionFile); }
                catch (IOException) { /* skip unreadable descriptions */ }
            }
            List<string> fileNames;
            try
            {
                fileNames = VisibleFiles(dir).Select(f => f.Name).Where(n => !IsDescriptionFile(n)).ToList();
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                fileNames = [];
            }

            var rank = 0;
            string? snippet = null;
            var matchedFiles = new List<string>();
            foreach (var term in terms)
            {
                if (Contains(name, term)) rank = Math.Max(rank, 0);
                else if (topics.Any(t => Contains(t, term))) rank = Math.Max(rank, 1);
                else if (fileNames.Any(f => Contains(f, term)))
                {
                    rank = Math.Max(rank, 2);
                    matchedFiles.AddRange(fileNames.Where(f => Contains(f, term) && !matchedFiles.Contains(f)));
                }
                else if (description != null && Contains(description, term))
                {
                    rank = Math.Max(rank, 3);
                    snippet ??= Snippet(description, term);
                }
                else
                {
                    rank = -1;
                    break;
                }
            }
            if (rank < 0) continue;
            matchedFiles.Sort(NameComparer);
            hits.Add((rank, new SearchResult(name, rel, topics, snippet, matchedFiles)));
        }

        return hits
            .OrderBy(h => h.Rank)
            .ThenBy(h => h.Result.Path, NameComparer)
            .Take(max)
            .Select(h => h.Result)
            .ToList();
    }

    /// <summary>Folders that have all of the given topics.</summary>
    public IReadOnlyList<SearchResult> FindByTopics(IEnumerable<string?> topics, int max = 200)
    {
        EnsureRoot();
        var wanted = NormalizeTopics(topics);
        if (wanted.Count == 0) return [];
        var result = new List<SearchResult>();
        foreach (var dir in AllFolders())
        {
            var folderTopics = ReadTopics(dir.FullName);
            if (!wanted.All(folderTopics.Contains)) continue;
            var rel = ToRelativePath(dir.FullName);
            result.Add(new SearchResult(rel.Length == 0 ? RootName : dir.Name, rel, folderTopics, null, []));
            if (result.Count >= max) break;
        }
        return result;
    }

    private static bool Contains(string text, string term) =>
        text.Contains(term, StringComparison.CurrentCultureIgnoreCase);

    private static string Snippet(string text, string term)
    {
        var index = text.IndexOf(term, StringComparison.CurrentCultureIgnoreCase);
        if (index < 0) return string.Empty;
        var start = Math.Max(0, index - SnippetRadius);
        var end = Math.Min(text.Length, index + term.Length + SnippetRadius);
        var snippet = string.Join(' ', text[start..end].Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return (start > 0 ? "…" : string.Empty) + snippet + (end < text.Length ? "…" : string.Empty);
    }

    // ---------------------------------------------------------------------

    private static void WriteText(string path, string content)
    {
        // UTF-8 without a BOM, via a temporary file so a failed write keeps the old content
        var temp = Path.Combine(Path.GetDirectoryName(path)!, $".save-{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(temp, content, new UTF8Encoding(false));
            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }
}
