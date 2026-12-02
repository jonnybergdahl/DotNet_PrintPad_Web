namespace Bergdahl.PrintPad.WebApp.Services;

/// <summary>
/// A request the design library cannot carry out. The controllers turn it into an HTTP status, the MCP tools
/// into an error result, so the message is written for the user.
/// </summary>
public class DesignException : Exception
{
    public DesignErrorKind Kind { get; }

    public DesignException(DesignErrorKind kind, string message) : base(message)
    {
        Kind = kind;
    }

    public static DesignException NotFound(string message) => new(DesignErrorKind.NotFound, message);
    public static DesignException Invalid(string message) => new(DesignErrorKind.Invalid, message);
    public static DesignException Conflict(string message) => new(DesignErrorKind.Conflict, message);

    public int StatusCode => Kind switch
    {
        DesignErrorKind.NotFound => StatusCodes.Status404NotFound,
        DesignErrorKind.Conflict => StatusCodes.Status409Conflict,
        _ => StatusCodes.Status400BadRequest,
    };
}

public enum DesignErrorKind
{
    Invalid,
    NotFound,
    Conflict,
}
