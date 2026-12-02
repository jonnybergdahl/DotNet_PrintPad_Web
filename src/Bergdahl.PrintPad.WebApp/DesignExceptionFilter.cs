using Bergdahl.PrintPad.WebApp.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace Bergdahl.PrintPad.WebApp;

/// <summary>
/// Turns a <see cref="DesignException"/> into its HTTP status, and file system errors into a 500,
/// both with an <c>{ "error": "…" }</c> body the frontend shows as is.
/// </summary>
public class DesignExceptionFilter : IExceptionFilter
{
    private readonly ILogger<DesignExceptionFilter> _logger;

    public DesignExceptionFilter(ILogger<DesignExceptionFilter> logger)
    {
        _logger = logger;
    }

    public void OnException(ExceptionContext context)
    {
        switch (context.Exception)
        {
            case DesignException design:
                context.Result = new ObjectResult(new { error = design.Message }) { StatusCode = design.StatusCode };
                context.ExceptionHandled = true;
                break;
            case IOException or UnauthorizedAccessException:
                _logger.LogError(context.Exception, "File system error in {Path}", context.HttpContext.Request.Path);
                context.Result = new ObjectResult(new { error = context.Exception.Message }) { StatusCode = StatusCodes.Status500InternalServerError };
                context.ExceptionHandled = true;
                break;
        }
    }
}
