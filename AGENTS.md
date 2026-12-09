# Agent instructions

PrintPad is a web app for keeping track of 3D designs stored as plain folders: an ASP.NET Core (.NET 10) backend in `src/Bergdahl.PrintPad.WebApp` serving a plain HTML, CSS and JavaScript frontend from `wwwroot`. The frontend follows the Bergdahl web app template ([Web_Bergdahl_Template](https://github.com/jonnybergdahl/Web_Bergdahl_Template)), and much of the app (sign-in, the MCP API key, the tree, dialogs, toasts) follows NodePad ([DotNet_NodePad_Web](https://github.com/jonnybergdahl/DotNet_NodePad_Web)). Keep the template's shell, look and conventions below, and put PrintPad's features inside them. Where PrintPad differs from the template, it says so under "PrintPad's differences from the template".

## The design folders

The root folder (`RootDirectory` in `printpad.json`, default `Designs`) holds the designs. Every folder below it is a node in the tree. A folder may hold `description.md` (its documentation), `description.meta` (its topics, comma separated; line breaks are read too), model files (`*.step`/`*.stp` shown in a 3D view, `*.sc` SolidCraft designs shown in 3D after `solidcraft-cli` converts them to GLB, or by the PNG at `cache/thumbnail.png` inside their zip when there is no `solidcraft-cli`) and any other files. Paths in the API and the MCP tools are relative to the root folder with forward slashes; `""` is the root. Names starting with a dot and NAS system folders (`@eaDir`, `#recycle`, …) are hidden and can't be reached.

`src/Bergdahl.PrintPad.WebApp/Designs` holds sample designs, checked in, like NodePad's `Pages` folder. Running from source uses them; the csproj leaves them out of a published build. Keep them small, and make new sample models with SolidCraft instead of copying third-party files. Don't change them while trying something out (see "Running it").

## Backend files (`src/Bergdahl.PrintPad.WebApp`)

| Path | Purpose |
| --- | --- |
| `Program.cs` | Configuration (`printpad.json`, `printpad.auth.json`), cookie and API key authentication, the MCP server, static files. |
| `Services/DesignLibrary.cs` | All file system work on the design folders: tree, folder contents, descriptions, topics, search, folder and file operations, `.sc` thumbnails. Shared by the controllers and the MCP tools. Every path goes through `ToFullPath`, which keeps it inside the root folder. |
| `Services/AppSettingsStore.cs` | Reads and writes `printpad.json` (root folder, allowed hosts, SolidCraft command line tool, mesh quality), and `IsHostAllowed`, which follows ASP.NET Core's host filtering rules. |
| `Services/SolidCraftConverter.cs` | Converts designs with `solidcraft-cli run --in <file> --out <file.ext>`, which picks the format from the extension: `.sc` files to GLB for the 3D view, and `.sc` and STEP files to STL and 3MF (`ExportFormats`) for download. Uses the tool set in Settings (`SolidCraftCli`) or `solidcraft-cli` on the PATH. STL and 3MF are made with `--quality` from the `MeshQuality` setting (standard, fine or finest). Keeps one mesh per file and format in the model cache folder (`ModelCacheDirectory`, default `ModelCache` in the content root), named after the file's modified time and size (and the quality, for STL and 3MF), so a changed file or a new quality is converted again. At most two conversions run at once. |
| `Services/DesignException.cs` | Expected failures (invalid, not found, conflict). `DesignExceptionFilter` turns them into `{ "error": "…" }` with the matching status; the frontend shows the message as is. |
| `FoldersController.cs` | `/api/folders` (tree, folder, create, rename, move, delete, description, topics), `/api/topics` and `/api/search`. |
| `FilesController.cs` | `/api/files` (raw, download, thumbnail, model, export, export-formats, upload, rename, delete). `model` is a `.sc` file as GLB and `export` a `.sc` or STEP file as STL or 3MF (`format=stl|3mf`, an attachment named after the file); both answer 404 when there is no `solidcraft-cli` and 400 when the conversion fails. `export-formats` lists the formats (none without the tool) and the mesh quality setting. `raw` serves only images, PDFs and text inline; everything else is an attachment, and SVG gets a sandboxing CSP, so no uploaded file runs as the site. |
| `SettingsController.cs` | `/api/settings`. Refuses a root folder that doesn't exist and an AllowedHosts value that would lock out the caller. |
| `AuthController.cs`, `Auth/` | The single account, the sign-in cookie and the MCP API key, as in NodePad. |
| `Mcp/DesignTools.cs` | The MCP tools: read tools plus `update_description`, `set_topics` and `create_folder`. Deliberately nothing that deletes, renames, moves or uploads. |

## Frontend files (`src/Bergdahl.PrintPad.WebApp/wwwroot`)

| Path | Purpose |
| --- | --- |
| `index.html` | The shell and all pages (folder, Settings, Account), plus the large model view and the confirm dialog. |
| `login.html` | Sign-in and first-run account creation. Served without signing in. |
| `css/theme.css` | Design tokens (colours, spacing, sizes) for light and dark. Copied unchanged from the template. |
| `css/app.css` | Layout and base components (`.card`, `.card-header`, `.grid`, `.table`, `.list`, `.button`, `.icon-button`, `.dropdown`, form controls, the tags input, `.muted`). Copied unchanged from the template. |
| `css/styles.css` | PrintPad's own styles on top of the template: tree, topic filter, folder page, model cards, files table, Toast UI editor, dialogs, toasts, and PrintPad's extra tokens. |
| `js/theme.js` | Theme switching. Copied unchanged from the template. Loaded in `<head>` without `defer` to avoid a flash of the wrong theme. |
| `js/tags.js` | The tags input (chips and suggestions), copied from the template. Its only change, marked in the file: suggestions come from `/api/topics`, most used first. Used for a folder's topics. |
| `js/shell.js` | Page switching (`showAppPage`, `activePage`), the mobile menu drawer, dropdown menus, the signed-in user's name, logout, app name and year. Adapted from the template's `app.js`. |
| `js/viewer.js` | `ModelViewer`: STEP and SolidCraft files in interactive 3D views, and the large view dialog. Loads three.js 0.147 and occt-import-js 0.0.23 from jsDelivr on first use, parses STEP files in a web worker, reads the GLB meshes of `.sc` files from `/api/files/model` (turning glTF's Y-up metres into Z-up millimetres, and leaving their colours to the theme like STEP files without colours), falls back to the `.sc` thumbnail when there is no mesh, and draws every view with one shared WebGL renderer copied into a 2D canvas per view (browsers allow only a few WebGL contexts per page). `exportStep` makes STL and 3MF files from STEP files in the browser, for servers without `solidcraft-cli`: it parses the file again as fine as the mesh quality setting asks (the same chord ratios as `solidcraft-cli --quality`), merges shared vertices so each body is a closed mesh, and writes binary STL, or 3MF as a zip deflated with `CompressionStream`. |
| `js/settings.js` | The Settings page (General, MCP server) and the Change password form on the Account page. |
| `js/app.js` | Addresses, the folder tree with the topic filter and drag-to-move, the folder page (topics, models with their download menus, description viewer and editor, files table), uploads, dialogs and toasts. A model's download is a plain link, or a menu with the file and the STL and 3MF exports: made by the server when `/api/files/export-formats` lists any, else by `ModelViewer.exportStep` for STEP files; the large view and the model files' rows in the files table get the same control. |
| `js/search.js` | The top-bar search, from the template, calling `/api/search`. It finds folders by name, topic, file name and description, and shows the files whose names matched. |
| `assets/app-icon.svg` | PrintPad's icon, shown with the app name in the top bar and on the login card. |
| `assets/favicon.svg` | Favicon, the blue "e" from the Bergdahl logo. `favicon.ico` is the fallback. |

All scripts are classic scripts sharing one global scope, loaded at the end of `<body>` in the order `shell.js`, `tags.js`, `viewer.js`, `settings.js`, `app.js`, `search.js`. Don't use ES modules. A script may call functions from a later one only from event handlers, after all scripts have loaded. Top-level names must be unique across the files.

Files that `login.html` uses must be listed in `publicFiles` in `Program.cs` (and in `App_Page_Redirects_To_Login_And_Login_Page_Is_Public` in `ApiTests.cs`). Everything else requires a signed-in user.

## Running it

```bash
dotnet run --project src/Bergdahl.PrintPad.WebApp
dotnet test
```

`publish-windows.sh` publishes for Windows (`win-x64`, framework-dependent) to `publish/`, the way PrintPad is deployed under IIS. It finds the .NET 10 SDK on the PATH or in `~/.dotnet`.

In Rider, use the shared **PrintPad** run configuration (`.run/PrintPad.run.xml`, the `http` profile from `launchSettings.json`, on http://localhost:5144).

The app keeps its settings in `printpad.json` and the account in `printpad.auth.json` in its content root. Don't create an account in, or overwrite, the developer's own files to try something out: run the built app from a scratch folder instead (`--contentRoot <scratch folder> --webroot <project>/wwwroot`) with test designs in `<scratch folder>/Designs` (a copy of the sample designs works well).

## Layout rules

The shell is a CSS grid in `.app`:

```
┌────────────────────────────────────────┐
│ topbar: icon + name . search . actions │
├──────────┬─────────────────────────────┤
│ sidebar  │ main (pages)                │
│ (tree)   │                             │
├──────────┴─────────────────────────────┤
│ footer: copyright line                 │
└────────────────────────────────────────┘
```

- **Top bar**: a three-column grid. Left: the app icon and app name in `.app-title`, linking to the root folder; the name comes from `<title>` and is hidden below 720px wide. Centre: the search field, exactly centred and at most 520px wide. Right: action icons in `.topbar-actions`, as `<button class="icon-button">` elements placed before the theme toggle. The order at the right end is always: app icons, theme toggle, account menu. Every icon button needs an `aria-label` and a `title`. Don't put anything else in the centre column.
- **Search**: results show as you type (from 2 characters). Ctrl/⌘ K or `/` focuses it, arrow keys and Enter pick a result, Escape closes. Below 560px wide the field collapses to a search icon in the actions, and opening it covers the whole top bar.
- **Left menu**: the root folder's name as the section heading (a link to the root, and the drop zone for moving folders there) with the topic filter button, then the folder tree (`#menu`, rendered by `app.js`). The tree scrolls on its own below the heading. Folders that hold model files get the `deployed_code` icon.
- **Main**: one `<section class="page" data-page="name">` per page: `folder` (the default), `settings` and `account`. Settings and Account start with a `<header class="page-header">` holding an `<h1>` and a one-line `<p>`; the folder page has breadcrumbs above its `<h1>` instead.
- **Folder page**: breadcrumbs, the folder name as `<h1>` with New folder, Upload and a ⋮ menu (Rename folder, Delete folder; hidden on the root), the topics (the template's `.tag-row`), then three cards: Models (hidden when there are none), Description and Files.
- **Account menu**: the `account_circle` button at the far right opens a dropdown with the signed-in user's name, **Account**, **Settings** and **Logout**. Add further items as `.dropdown-item` elements with `role="menuitem"`, keeping Logout last.
- **Footer**: one centred, muted line in the form `PrintPad, Copyright© <year>, Jonny Bergdahl, GitHub`, where GitHub links to the repo. The year is filled in from the current date. Don't add navigation or other content.
- Below 800px wide the menu becomes a drawer opened with the menu button that appears left of the app icon. Don't remove that button. Opening a folder closes the drawer.

### Addresses and pages

- A folder's address is `#/Folder/Sub` (each segment URI-encoded); `#/` and the bare address are the root folder. The other pages are `#settings` and `#account` (`APP_PAGE_HASHES` in `app.js`).
- Every way of opening a folder (tree, breadcrumbs, search, back and forward) changes the address, and `navigateToUrl` in `app.js` shows what it points at, after checking for an unsaved description. `shell.js`'s `showAppPage(name)` only switches the sections, the menu highlight, the tab title and the drawer.
- To add a page: add its section in `<main>`, its address to `APP_PAGE_HASHES`, and a way to reach it (a `.dropdown-item` in the account menu). If it needs loading, call its loader from `openAppPage`.
- The browser tab shows `<what is shown> · PrintPad` (`setAppTitle`).

## PrintPad's differences from the template

- **No template router**: folder addresses aren't page names, so `shell.js` and `app.js` handle pages as described above.
- **Settings and Account are in the account menu**; the left menu holds only the folder tree.
- **Sign-in is real**: `login.html` posts to `/api/auth/login` (or `/api/auth/setup` on first run), and the server sends anyone without a session there. The app has no `.login` section and doesn't use `data-auth` or the template's `auth.js`. The user name comes from `/api/auth/status`.
- **Wider menu**: `styles.css` sets `--sidebar-width: 280px` for the tree.
- **Wider folder page**: `.page-folder` is up to 1200px wide, so more model cards fit in a row.
- **`.main` is positioned** (`position: relative` in `styles.css`), so absolutely positioned content, such as the editor's panes, scrolls with it instead of stretching the document.
- **Extra tokens** in `styles.css`: `--color-success` and `--color-warning`, used by toasts, defined in all three theme blocks like the template's tokens.
- **Dialogs and toasts** (`.modal-overlay`, `.modal`, `.toast`) are PrintPad components, taken from NodePad; the template has none. They use the template's tokens, and the overlay shadow is the drawer shadow.
- **Toast UI Editor** renders and edits descriptions. It takes its theme as an option, so `app.js` recreates the viewer and editor when the effective theme changes. It sets its height on its own element, so the editor gets an inner host element inside the fixed-height `#description-edit`.
- **The 3D view** draws on a transparent background inside the card's `--color-bg` stage; `viewer.js` changes the model and edge colours with the theme.

## Forms

Copy the markup on the Settings and Account pages:

- **Text, URL, password, select, textarea**: `<label class="field"><span>Label</span><input …></label>`. Add `<small class="field-hint">…</small>` after the control for help text.
- **Select**: wrap the `<select>` in `<span class="select">` to get the Material Symbols chevron.
- **Tags**: the template's tags input, as in the folder's Topics field: a `<div class="field">` with a `<label for>`, then `<div class="tags" data-tags>` holding a `.tags-input` text field and a hidden input with the tags, comma separated. Set the tags by setting the hidden input's value and dispatching `change` on it; read them from its value. Show tags read-only with `<ul class="tag-row">` and `.tag` (the folder's topics in view mode are `.tag` buttons that toggle the topic filter).
- **Checkbox**: `<label class="check"><input type="checkbox"><span>Label<small class="field-hint">…</small></span></label>`.
- **Layout**: `.form-grid` puts fields in responsive columns, `.form-stack` stacks them. `.inline-form` (PrintPad) puts a field and its button on one line. Group related settings in cards with a `.card-header`.
- **Actions**: a `.form-actions` row with at most one primary `.button`, `.button.secondary` for the rest, and a `.form-status` element with `role="status"` for messages like "Settings saved."
- Every control needs a visible label. Don't use placeholders as labels.

## Dropdown menus

Use the same pattern as the account menu:

```html
<div class="dropdown" data-dropdown>
  <button class="icon-button" type="button" data-dropdown-toggle aria-haspopup="menu" aria-expanded="false" aria-label="…" title="…">
    <span class="icon">more_vert</span>
  </button>
  <div class="dropdown-menu" role="menu" hidden>
    <a class="dropdown-item" href="#page" role="menuitem"><span class="icon">…</span>Label</a>
    <button class="dropdown-item" type="button" role="menuitem"><span class="icon">…</span>Label</button>
  </div>
</div>
```

`shell.js` handles opening, closing on outside click or Escape, and arrow-key navigation.

## Theme rules

- Use only the CSS variables from `css/theme.css` (and PrintPad's extra tokens in `styles.css`) for colour. Never hard-code colours in components or inline styles.
- Don't edit `theme.css`, `app.css` or `theme.js`: they are copies of the template, so template updates can be taken over as they are. Put overrides and additions in `styles.css`.
- When you add a token, define it in all three places: `:root` (light), the `prefers-color-scheme: dark` block, and `:root[data-theme="dark"]`. The two dark blocks must stay identical.
- The theme is stored in `localStorage` under the key `theme` with the values `system`, `light` or `dark`. The toggle cycles through them in that order.
- Check every change in both light and dark, including the editor and the 3D view, before you call it done.

## Icons

- Use [Material Symbols Outlined](https://fonts.google.com/icons), loaded from Google Fonts.
- Write an icon as `<span class="icon">icon_name</span>`, using the icon's ligature name in lower snake case.
- Icons are outlined by default. Filled icons are used only for the active menu entry and the selected folder in the tree.
- Don't mix in other icon sets, emoji or image icons.
- When an icon stands alone (no visible text), the surrounding button must have an `aria-label`.

## Logo and brand colours

- The UI identifies the app by its own icon (`assets/app-icon.svg`, an isometric cube) and name.
- Brand colours: grey `#838281`, blue `#0093dd`. The blue is the accent colour of the UI. Text-coloured uses (links, active menu item, icons) use `--color-accent`. Primary buttons use the exact logo blue (`--color-primary`), with white text in light mode and dark text in dark mode; keep their labels short.

## Design principles

The look is clean and quiet. Before adding something, ask whether it's needed.

- Lots of whitespace, few borders, no gradients, no heavy shadows. Shadows are only for overlays: the drawer, dropdowns, popovers, dialogs and toasts.
- One accent colour (brand blue), for the active state, primary buttons and links, not for decoration.
- One primary button per view at most (Edit or Save in the Description card). Other actions use `.button.secondary` or an `.icon-button`. Destructive secondary buttons add `.danger`.
- Group content in `.card` elements. A card may start with a `.card-header` (icon + title on a tinted strip); give every card in the same group a header, or none of them.
- Text is the system font stack, code the mono stack. Headings are semi-bold, body text is regular. Use `.muted` for secondary text.
- Use the spacing tokens (`--space-1` to `--space-6`) and radius tokens instead of arbitrary values.
- No banners, splash screens, badges or animations that don't help the user. Transitions are short (`--transition`) and respect `prefers-reduced-motion`.

## Accessibility

- Use real `<button>` and `<a>` elements, never clickable `<div>`s, for anything new.
- Keep visible focus outlines.
- Text must meet WCAG AA contrast in both themes.
- Keep the layout usable at 375px wide with no horizontal scrolling.

## Documentation

The user documentation is `README.md`. When a change alters what it describes (features, settings, the MCP tools, the file layout), update it in the same change.

`docs/images` holds the README's screenshots, as PNG (not WebP). They show the sample designs, run from a scratch folder as described in "Running it", at 1280×800 with a pixel ratio of 2 (the phone one at 390×844). When a change alters what one of them shows, take it again the same way.
