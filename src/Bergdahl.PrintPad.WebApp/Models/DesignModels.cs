namespace Bergdahl.PrintPad.WebApp.Models;

/// <summary>A folder in the tree. Paths are relative to the root folder, with forward slashes; "" is the root.</summary>
public record FolderNode(string Name, string Path, IReadOnlyList<string> Topics, bool HasModels, IReadOnlyList<FolderNode> Children);

/// <summary>Everything the folder page shows.</summary>
public record FolderDetails(
    string Name,
    string Path,
    IReadOnlyList<string> Topics,
    string? Description,
    IReadOnlyList<ModelEntry> Models,
    IReadOnlyList<FileEntry> Files,
    IReadOnlyList<SubfolderEntry> Folders);

/// <summary>A model file: "step" (STEP geometry) or "sc" (SolidCraft design, with a thumbnail).</summary>
public record ModelEntry(string Name, string Path, string Kind, long Size, DateTime Modified);

public record FileEntry(string Name, string Path, long Size, DateTime Modified);

public record SubfolderEntry(string Name, string Path, IReadOnlyList<string> Topics, bool HasModels);

/// <summary>A folder found by search or topic. <c>Files</c> holds the names of its files that matched the search.</summary>
public record SearchResult(string Name, string Path, IReadOnlyList<string> Topics, string? Snippet, IReadOnlyList<string> Files);

public record TopicCount(string Topic, int Count);
