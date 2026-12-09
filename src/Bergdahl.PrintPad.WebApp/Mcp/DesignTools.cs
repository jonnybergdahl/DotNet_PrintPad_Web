using System.ComponentModel;
using Bergdahl.PrintPad.WebApp.Models;
using Bergdahl.PrintPad.WebApp.Services;
using ModelContextProtocol;
using ModelContextProtocol.Server;

namespace Bergdahl.PrintPad.WebApp.Mcp;

/// <summary>
/// MCP tools for the design folders: browse, search and read them, and edit their descriptions and topics.
/// There is deliberately no tool that deletes, renames, moves or uploads anything.
/// </summary>
[McpServerToolType]
public class DesignTools
{
    public const string Instructions =
        "PrintPad keeps 3D designs in a folder tree. Each folder is one design or a group of designs. " +
        "A folder may hold description.md (its documentation, Markdown), description.meta (its topics), " +
        "model files (.step/.stp STEP geometry and .sc SolidCraft designs) and other files (.f3d, .pdf, .3mf, …). " +
        "Paths are relative to the root folder and use forward slashes, e.g. 'Enclosures/ESP32 Case'; an empty string is the root folder. " +
        "Topics are lower case keywords. Use search_designs, find_by_topic or list_folders to find a folder, read_folder to see what it holds, " +
        "and read the description before update_description, since that replaces the whole description. " +
        "Nothing can be deleted, renamed or uploaded through this server.";

    public record FolderSummary(string Name, string Path, IReadOnlyList<string> Topics, bool HasModels, IReadOnlyList<FolderSummary>? Folders);

    public record FolderContent(
        string Name,
        string Path,
        IReadOnlyList<string> Topics,
        string? Description,
        IReadOnlyList<FileInfoResult> Models,
        IReadOnlyList<FileInfoResult> Files,
        IReadOnlyList<string> Folders);

    public record FileInfoResult(string Name, string Path, long Size, DateTime ModifiedUtc, string? ModelKind);

    public record TopicsResult(string Path, IReadOnlyList<string> Topics);

    public record CreatedFolder(string Path);

    [McpServerTool(Name = "list_folders", Title = "List folders", ReadOnly = true, OpenWorld = false)]
    [Description("Returns the folder tree below a folder, with each folder's topics and whether it holds model files.")]
    public static FolderSummary ListFolders(
        DesignLibrary library,
        [Description("Folder to start from; empty for the root folder.")] string path = "",
        [Description("How many levels of subfolders to include (1-20).")] int depth = 3)
    {
        return Run(() =>
        {
            var tree = library.GetTree();
            var start = Find(tree, DesignLibrary.NormalizePath(path))
                        ?? throw DesignException.NotFound($"Folder not found: {path}");
            return Summarize(start, Math.Clamp(depth, 1, 20));
        });
    }

    [McpServerTool(Name = "search_designs", Title = "Search designs", ReadOnly = true, OpenWorld = false)]
    [Description("Finds folders whose name, topics, file names or description contain all the words in the query. Name matches come first. Each result lists the files whose names matched.")]
    public static IReadOnlyList<SearchResult> SearchDesigns(
        DesignLibrary library,
        [Description("Words to search for.")] string query,
        [Description("Maximum number of results (1-200).")] int limit = 20)
    {
        return Run(() => library.Search(query, Math.Clamp(limit, 1, 200)));
    }

    [McpServerTool(Name = "find_by_topic", Title = "Find by topic", ReadOnly = true, OpenWorld = false)]
    [Description("Lists the folders that have all of the given topics.")]
    public static IReadOnlyList<SearchResult> FindByTopic(
        DesignLibrary library,
        [Description("Comma separated topics, e.g. 'esp32, enclosure'.")] string topics)
    {
        return Run(() => library.FindByTopics([topics]));
    }

    [McpServerTool(Name = "list_topics", Title = "List topics", ReadOnly = true, OpenWorld = false)]
    [Description("Lists every topic in use with the number of folders that have it.")]
    public static IReadOnlyList<TopicCount> ListTopics(DesignLibrary library)
    {
        return Run(library.GetAllTopics);
    }

    [McpServerTool(Name = "read_folder", Title = "Read folder", ReadOnly = true, OpenWorld = false)]
    [Description("Returns a folder's topics, its description (Markdown, null when it has none), its model files, all its other files and its subfolders.")]
    public static FolderContent ReadFolder(
        DesignLibrary library,
        [Description("Path of the folder; empty for the root folder.")] string path = "")
    {
        return Run(() =>
        {
            var folder = library.GetFolder(path);
            return new FolderContent(
                folder.Name,
                folder.Path,
                folder.Topics,
                folder.Description,
                folder.Models.Select(m => new FileInfoResult(m.Name, m.Path, m.Size, m.Modified, m.Kind)).ToList(),
                folder.Files
                    .Where(f => DesignLibrary.ModelKind(f.Name) is null)
                    .Select(f => new FileInfoResult(f.Name, f.Path, f.Size, f.Modified, null))
                    .ToList(),
                folder.Folders.Select(f => f.Path).ToList());
        });
    }

    [McpServerTool(Name = "update_description", Title = "Update description", ReadOnly = false, Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("Replaces a folder's description.md with new Markdown, creating it when the folder has none. Read the folder first.")]
    public static string UpdateDescription(
        DesignLibrary library,
        [Description("Path of the folder; empty for the root folder.")] string path,
        [Description("The complete new Markdown content.")] string markdown)
    {
        return Run(() =>
        {
            library.SaveDescription(path, markdown);
            return $"Saved the description of '{DesignLibrary.NormalizePath(path)}'.";
        });
    }

    [McpServerTool(Name = "set_topics", Title = "Set topics", ReadOnly = false, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("Replaces a folder's topics (description.meta). Topics are stored in lower case; an empty list removes them all.")]
    public static TopicsResult SetTopics(
        DesignLibrary library,
        [Description("Path of the folder; empty for the root folder.")] string path,
        [Description("The complete list of topics.")] string[] topics)
    {
        return Run(() => new TopicsResult(DesignLibrary.NormalizePath(path), library.SetTopics(path, topics)));
    }

    [McpServerTool(Name = "create_folder", Title = "Create folder", ReadOnly = false, Destructive = false, Idempotent = false, OpenWorld = false)]
    [Description("Creates a new folder inside an existing folder. Fails if the name is taken.")]
    public static CreatedFolder CreateFolder(
        DesignLibrary library,
        [Description("Path of the parent folder; empty for the root folder.")] string parent,
        [Description("Name of the new folder, without slashes.")] string name)
    {
        return Run(() => new CreatedFolder(library.CreateFolder(parent, name)));
    }

    private static FolderNode? Find(FolderNode node, string path)
    {
        if (node.Path == path) return node;
        foreach (var child in node.Children)
        {
            if (path == child.Path || path.StartsWith(child.Path + "/", StringComparison.Ordinal))
            {
                return Find(child, path);
            }
        }
        return null;
    }

    private static FolderSummary Summarize(FolderNode node, int depth)
    {
        return new FolderSummary(node.Name, node.Path, node.Topics, node.HasModels,
            depth > 0 ? node.Children.Select(c => Summarize(c, depth - 1)).ToList() : null);
    }

    /// <summary>Turns expected failures into tool errors the model can read and act on.</summary>
    internal static T Run<T>(Func<T> action)
    {
        try
        {
            return action();
        }
        catch (DesignException ex)
        {
            throw new McpException(ex.Message);
        }
        catch (UnauthorizedAccessException)
        {
            throw new McpException("Access denied");
        }
        catch (IOException ex)
        {
            throw new McpException(ex.Message);
        }
    }
}
