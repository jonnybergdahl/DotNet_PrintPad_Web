using System.Threading.RateLimiting;
using Bergdahl.PrintPad.WebApp;
using Bergdahl.PrintPad.WebApp.Auth;
using Bergdahl.PrintPad.WebApp.Logging;
using Bergdahl.PrintPad.WebApp.Mcp;
using Bergdahl.PrintPad.WebApp.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;

var builder = WebApplication.CreateBuilder(args);
// User-adjustable settings (RootDirectory, AllowedHosts, SolidCraftCli), written by the Settings page
builder.Configuration.AddJsonFile(AppSettingsStore.FileName, optional: true, reloadOnChange: true);
// The account lives in its own file so it stays out of source control
builder.Configuration.AddJsonFile(CredentialStore.FileName, optional: true, reloadOnChange: true);

builder.Services.AddControllers(options =>
{
    options.InputFormatters.Add(new TextPlainInputFormatter());
    options.Filters.Add<DesignExceptionFilter>();
});

var contentRoot = builder.Environment.ContentRootPath;
builder.Services.AddSingleton(sp => new AppSettingsStore(sp.GetRequiredService<IConfiguration>(), Path.Combine(contentRoot, AppSettingsStore.FileName)));
// The design folders, shared by the REST API and the MCP tools
builder.Services.AddSingleton<DesignLibrary>();
// SolidCraft files converted to GLB meshes for the 3D view, kept in the model cache folder
var modelCacheDir = Path.Combine(contentRoot, builder.Configuration.GetValue<string>("ModelCacheDirectory") ?? "ModelCache");
builder.Services.AddSingleton(sp => new SolidCraftConverter(
    sp.GetRequiredService<DesignLibrary>(), sp.GetRequiredService<AppSettingsStore>(), modelCacheDir,
    sp.GetRequiredService<ILogger<SolidCraftConverter>>()));

builder.Logging.ClearProviders();
builder.Logging.AddConsole();
builder.Logging.AddDebug();
builder.Services.Configure<FileLoggerOptions>(builder.Configuration.GetSection("Logging:File"));
builder.Services.AddSingleton<ILoggerProvider, FileLoggerProvider>();

// Authentication: a single account stored in printpad.auth.json, signed in with a cookie
var authFilePath = Path.Combine(contentRoot, CredentialStore.FileName);
builder.Services.AddSingleton(sp => new CredentialStore(sp.GetRequiredService<IConfiguration>(), authFilePath));

// Persist data protection keys so auth cookies survive restarts and IIS app pool recycles
var keysDir = builder.Configuration.GetValue<string>("DataProtectionKeysDirectory") ?? "Keys";
builder.Services.AddDataProtection()
    .SetApplicationName("PrintPad")
    .PersistKeysToFileSystem(new DirectoryInfo(Path.Combine(contentRoot, keysDir)));

builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    // API key (Authorization: Bearer / X-Api-Key) for the MCP endpoint
    .AddScheme<AuthenticationSchemeOptions, ApiKeyAuthenticationHandler>(ApiKeyAuthenticationHandler.SchemeName, null)
    .AddCookie(options =>
    {
        options.Cookie.Name = "PrintPad.Auth";
        options.Cookie.HttpOnly = true;
        options.Cookie.SameSite = SameSiteMode.Strict;
        options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        options.ExpireTimeSpan = TimeSpan.FromDays(30);
        options.SlidingExpiration = true;
        options.LoginPath = "/login.html";
        options.Events.OnRedirectToLogin = context =>
        {
            // API callers get a 401 instead of an HTML redirect
            if (context.Request.Path.StartsWithSegments("/api"))
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return Task.CompletedTask;
            }
            context.Response.Redirect(context.RedirectUri);
            return Task.CompletedTask;
        };
        options.Events.OnValidatePrincipal = async context =>
        {
            // Reject cookies issued before the last password change (or for a removed account)
            var credentials = context.HttpContext.RequestServices.GetRequiredService<CredentialStore>();
            var stamp = context.Principal?.FindFirst(AuthController.StampClaim)?.Value;
            if (!credentials.IsConfigured || stamp != credentials.Stamp)
            {
                context.RejectPrincipal();
                await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            }
        };
    });

// Everything requires a signed-in user unless explicitly marked [AllowAnonymous]
builder.Services.AddAuthorization(options =>
{
    options.FallbackPolicy = new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build();
    options.AddPolicy(Program.McpPolicy, policy => policy
        .AddAuthenticationSchemes(ApiKeyAuthenticationHandler.SchemeName)
        .RequireAuthenticatedUser());
});

// MCP server (Streamable HTTP) so AI assistants can browse the designs and edit descriptions and topics
builder.Services.AddMcpServer(options =>
    {
        options.ServerInfo = new ModelContextProtocol.Protocol.Implementation
        {
            Name = "PrintPad",
            Version = typeof(Program).Assembly.GetName().Version?.ToString() ?? "1.0.0",
        };
        options.ServerInstructions = DesignTools.Instructions;
    })
    .WithHttpTransport()
    .WithTools<DesignTools>();

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy(AuthController.LoginRateLimitPolicy, context =>
        RateLimitPartition.GetFixedWindowLimiter(
            context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions { PermitLimit = 5, Window = TimeSpan.FromMinutes(1) }));
});

var app = builder.Build();

if (app.Environment.IsDevelopment())
{
    app.UseDeveloperExceptionPage();
}
else
{
    app.UseExceptionHandler("/error");
}

if (!app.Services.GetRequiredService<CredentialStore>().IsConfigured)
{
    app.Logger.LogWarning("No account configured. Open PrintPad in a browser to create one.");
}

// The default root folder is created on first start; a root folder set on the Settings page must already exist
var settings = app.Services.GetRequiredService<AppSettingsStore>();
if (string.IsNullOrWhiteSpace(settings.Current.RootDirectory))
{
    Directory.CreateDirectory(DesignLibrary.ResolveRoot(null, contentRoot));
}
var library = app.Services.GetRequiredService<DesignLibrary>();
if (!library.RootExists)
{
    app.Logger.LogWarning("The root folder {Root} does not exist. Change it on the Settings page.", library.RootPath);
}

// The login page and the assets it uses are served before authentication kicks in
var publicFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
{
    "/login.html", "/favicon.ico", "/assets/favicon.svg", "/assets/app-icon.svg",
    "/css/theme.css", "/css/app.css", "/js/theme.js",
};
// Browsers ask every time (a cheap 304 when unchanged), so an updated app.js or styles.css is used at once
var staticFileOptions = new StaticFileOptions
{
    OnPrepareResponse = context => context.Context.Response.Headers.CacheControl = "no-cache",
};
app.UseWhen(context => publicFiles.Contains(context.Request.Path.Value ?? string.Empty), branch => branch.UseStaticFiles(staticFileOptions));

app.UseRouting();
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.UseDefaultFiles();
app.UseStaticFiles(staticFileOptions);

app.MapControllers();
app.MapMcp("/mcp").RequireAuthorization(Program.McpPolicy);

app.Run();

// Exposed for integration tests (WebApplicationFactory)
public partial class Program
{
    internal const string McpPolicy = "Mcp";
}
