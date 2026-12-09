# PrintPad

A web app for keeping track of 3D designs. PrintPad shows a folder tree of your designs and, for each folder, its topics, previews of its models, its documentation and its files. Everything stays as plain files in plain folders on your disk.

<p align="center">
  <img src="src/Bergdahl.PrintPad.WebApp/wwwroot/assets/app-icon.svg" alt="PrintPad icon" width="96" />
</p>

<p align="center">
  <a href="https://dotnet.microsoft.com/en-us/download/dotnet/10.0"><img alt=".NET" src="https://img.shields.io/badge/.NET-10.0-512BD4?logo=dotnet" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-green.svg" /></a>
</p>

---

![A design folder in PrintPad: the folder tree, topics, 3D previews of the models and the description](docs/images/folder-light.png)

## What you can do with PrintPad

- Browse your design folders in a tree, or jump to one with the search field, which looks in folder names, topics, file names and descriptions
- See STEP models and SolidCraft designs in an interactive 3D view, and download them as STL or 3MF
- Write each folder's documentation in Markdown, with a live preview
- Tag folders with topics, and filter the tree by topic
- Upload files by dragging them onto the page, and download, rename or delete them
- Create, rename, move and delete folders
- Let AI assistants such as Claude browse your designs and edit descriptions and topics through the built-in MCP server

## Screenshots

**Dark mode**, with the download menu of a model: the file itself, or the model as STL or 3MF.

![A design folder in dark mode, with a model's download menu open](docs/images/folder-dark.png)

**Large view**: open a model in a dialog to turn it around.

![A SolidCraft design in the large 3D view](docs/images/model-view.png)

**Editing the description** in Markdown, with a live preview.

![The description editor, with Markdown on the left and the preview on the right](docs/images/editor.png)

**On a phone**, the folder tree is in the menu.

<p align="center">
  <img src="docs/images/phone.png" alt="PrintPad on a phone, showing a design folder in dark mode" width="300" />
</p>

## How your designs are stored

PrintPad works on a root folder. Every folder below it is a node in the tree, and a folder can hold:

| File | What PrintPad does with it |
| --- | --- |
| `description.md` | The folder's documentation, shown and edited as Markdown. |
| `description.meta` | The folder's topics, separated by commas (line breaks also work). Topics are stored in lower case. |
| `*.step`, `*.stp` | STEP models, shown in an interactive 3D view. |
| `*.sc` | SolidCraft designs, shown in 3D when SolidCraft's command line tool is on the server (see **Settings**), otherwise as the thumbnail stored inside the file. |
| Anything else | Listed in the files table (`*.f3d`, `*.pdf`, `*.3mf`, images, …). |

Names that start with a dot, and NAS system folders such as `@eaDir` and `#recycle`, are hidden.

## Quick start

1. Install the [.NET 10 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/10.0).
2. From the repository root, run:

   ```bash
   dotnet run --project src/Bergdahl.PrintPad.WebApp
   ```

3. Open the address it shows, for example http://localhost:5144, and create your account. Run from the source code, PrintPad starts with a few sample designs (the `Designs` folder in the project).
4. Open **Settings** from the account menu and set the root folder to the folder that holds your designs.

## The folder page

- **Heading and topics**: the folder's name, with its topics below it. Select a topic to filter the tree by it, or the pencil to edit the topics.
  - In the Topics field, type a topic and press Enter, comma or space. Each topic shows as a chip with a button to remove it, and Backspace in the empty field removes the last one. A folder can have up to 20 topics.
  - Topics are lower case letters, digits and hyphens (for example `3d-printing`), at most 50 characters.
  - While you type, PrintPad suggests the topics other folders already use, matching what you type. Pick one with the arrow keys and Enter, or with the mouse. The arrow keys in the empty field list the most used topics.
  - Enter in the empty field saves the topics, and Escape cancels.
- **Models**: one card per model file. STEP models and SolidCraft designs load in a 3D view: drag to rotate, right-drag or Shift-drag to pan, scroll to zoom, double-click to reset. **Large view** opens the model in a dialog. **Download** gets the file itself, or the model as **STL** or **3MF**, ready for a slicer. When SolidCraft's command line tool is on the server, it makes these for STEP models and SolidCraft designs. Without it, your browser makes them for STEP models (SolidCraft designs then offer only the file itself). **Mesh quality** in **Settings** sets how smooth curved faces are. The 3D viewer (three.js and OpenCascade, about 8 MB) is loaded from the jsDelivr CDN the first time a folder with a STEP file is opened.
- **Description**: `description.md`, rendered. **Edit** opens the Markdown editor; **Save** (or Ctrl/⌘ S) writes the file. Images pasted or dropped into the editor are stored in the folder. Relative links point at files in the folder (`[drawing](drawing.pdf)`) or at other folders (`[lid](../Lid)`); a link starting with `/` starts at the root folder.
- **Files**: the files in the folder (subfolders are in the menu). Images, PDFs and text open in the browser when you select their name; use the buttons to download, rename or delete any file. Model files have the same download menu as their cards.

Use **New folder** and **Upload** at the top, or drag files from your desktop onto the page. Uploading a file that already exists asks before replacing it. The ⋮ menu renames or deletes the open folder. Drag folders in the tree to move them; drop on the root folder's name at the top to move a folder there.

Every folder has its own address, for example `http://<your-printpad-host>/#/Enclosures/ESP32%20Case`, so you can bookmark and share it. Settings are at `/#settings` and the Account page at `/#account`.

## Settings

Open **Settings** from the account menu (the account button at the right end of the top bar).

- **Root folder**: the folder that holds your designs, as a path relative to PrintPad's folder or an absolute path. It must exist. It takes effect at once. The default is `Designs` in PrintPad's folder. Run from the source code, that folder holds the sample designs; a published build creates it empty on first start.
- **Allowed hosts**: the host names PrintPad answers to, separated by semicolons, for example `printpad.example.com;localhost`. `*` allows all, and `*.example.com` allows all subdomains. Requests for any other host name are refused. It takes effect at once, and PrintPad won't save a value that would lock out the address you are using.
- **SolidCraft command line tool**: shows SolidCraft designs in 3D, and lets you download STEP models and SolidCraft designs as STL or 3MF. Leave it empty to use `solidcraft-cli` on the PATH, or give its full path, for example `C:\Program Files\SolidCraft\solidcraft-cli.exe`. The hint below the field shows the tool PrintPad found, or "not found". Without it, SolidCraft designs show their thumbnail and can only be downloaded as they are, and the browser makes STL and 3MF files from STEP models itself. PrintPad converts each design to a mesh the first time it is shown or downloaded, and again when the file changes, and keeps the meshes in the `ModelCache` folder.
- **Mesh quality**: how closely STL and 3MF downloads follow curved faces: **Standard**, **Fine** or **Finest**. Finer meshes have smoother curves, but are larger files and take longer to make. It applies to the downloads SolidCraft's tool makes and to the ones your browser makes, not to the 3D view. Reload open pages after changing it.

All of these are stored in `printpad.json` in PrintPad's folder.

## Signing in

PrintPad is protected by a single account. Everything — the app, the API and your files — requires you to be signed in.

- First start: open PrintPad in your browser and create your account (a user name and a password of at least 6 characters). Do this right after installing, since whoever opens the app first gets to create the account.
- The account is stored in `printpad.auth.json` next to `printpad.json` (it is git-ignored). The password is stored as a salted PBKDF2 hash, never in plain text.
- Change your password on the **Account** page. Other browsers that are signed in will be signed out.
- Forgot your password? Stop PrintPad, delete `printpad.auth.json`, start it again and create a new account.
- Too many failed sign-in attempts from the same address are blocked for a minute.

## Using PrintPad from Claude and other AI assistants (MCP)

PrintPad has a built-in MCP server, so AI assistants such as Claude Code can browse and search your designs, read folders, and edit descriptions and topics. Nothing can be deleted, renamed, moved or uploaded through it.

1. In PrintPad, open **Settings** and select **Generate API key** under **MCP server**. Copy the key right away — it is only shown once. Generating a new key replaces the old one, and **Revoke key** turns MCP access off.
2. Add the server to your assistant using the MCP server URL shown in Settings (for example `http://<your-printpad-host>/mcp`) and send the key as a bearer token. For Claude Code:

   ```bash
   claude mcp add --scope user --transport http printpad http://<your-printpad-host>/mcp --header "Authorization: Bearer <your-key>"
   ```

   Other clients that support Streamable HTTP work the same way; the key can also be sent as an `X-Api-Key` header.

Tools: `list_folders`, `search_designs`, `find_by_topic`, `list_topics`, `read_folder`, `update_description`, `set_topics` and `create_folder`.

The API key only grants access to `/mcp`, not to the rest of the app. Only a hash of the key is stored (in `printpad.auth.json`).

## Hosting

- A published build doesn't include `printpad.json`, `printpad.auth.json` or a local `Designs` folder, so deploying a new version keeps the server's settings, account and designs.
- PrintPad writes `printpad.json` (settings), `printpad.auth.json` (account), a `Keys` folder (the keys that protect sign-in cookies, so you stay signed in across restarts) and a `ModelCache` folder (designs converted for the 3D view and for STL and 3MF downloads) in its folder, so it needs write access there, and to the root folder.
- Use HTTPS if PrintPad is reachable from other machines, so passwords and cookies are not sent in clear text.

### Windows (IIS)

- Publish with `./publish-windows.sh`, which writes the site to the `publish` folder, or with `dotnet publish src/Bergdahl.PrintPad.WebApp -c Release -o publish`, and copy it to the IIS site's folder. The server needs the [ASP.NET Core 10 Hosting Bundle](https://dotnet.microsoft.com/en-us/download/dotnet/10.0).
- To show SolidCraft designs in 3D and offer STL and 3MF downloads, install SolidCraft on the server. IIS reads the PATH when it starts, so after adding `solidcraft-cli` to the system PATH, restart IIS (`iisreset`) or set the tool's full path in **Settings**. The app pool's account must be allowed to run it.
- Raise `maxAllowedContentLength` in `web.config` if you upload files larger than 30 MB; PrintPad itself has no upload limit.

### Linux

PrintPad runs as a service under systemd, optionally behind a reverse proxy such as nginx for HTTPS.

1. Install the ASP.NET Core 10 runtime on the server, for example on Ubuntu:

   ```bash
   sudo apt install aspnetcore-runtime-10.0
   ```

   For other distributions, see [Install .NET on Linux](https://learn.microsoft.com/dotnet/core/install/linux).

2. Publish PrintPad on a machine with the .NET 10 SDK. Use `linux-arm64` instead of `linux-x64` for a Raspberry Pi or another ARM server:

   ```bash
   dotnet publish src/Bergdahl.PrintPad.WebApp -c Release -r linux-x64 --self-contained false -o publish-linux
   ```

3. Copy the `publish-linux` folder to the server as `/opt/printpad`, and give it a user of its own that can write there:

   ```bash
   sudo useradd --system --home-dir /opt/printpad --shell /usr/sbin/nologin printpad
   ```

   ```bash
   sudo chown -R printpad:printpad /opt/printpad
   ```

   The `printpad` user also needs write access to your designs folder.

4. Create `/etc/systemd/system/printpad.service`. PrintPad keeps its files in its working directory, so `WorkingDirectory` must be the PrintPad folder:

   ```ini
   [Unit]
   Description=PrintPad
   After=network-online.target
   Wants=network-online.target

   [Service]
   User=printpad
   WorkingDirectory=/opt/printpad
   ExecStart=/usr/bin/dotnet /opt/printpad/Bergdahl.PrintPad.WebApp.dll
   Environment=ASPNETCORE_URLS=http://0.0.0.0:5000
   Environment=DOTNET_NOLOGO=1
   Restart=always
   RestartSec=10
   KillSignal=SIGINT

   [Install]
   WantedBy=multi-user.target
   ```

   Use `http://127.0.0.1:5000` instead when a reverse proxy on the same machine is the only way in. If `dotnet` is somewhere else (`which dotnet`), change `ExecStart` to match.

5. Start it, and have it start at boot:

   ```bash
   sudo systemctl enable --now printpad
   ```

   Open `http://<your-server>:5000` and create your account. `journalctl -u printpad -f` shows its log, and the `Logs` folder in `/opt/printpad` holds the log files.

6. Open **Settings** and set the root folder to your designs, as an absolute path, for example `/srv/designs` or a mounted NAS share such as `/mnt/designs`.

Notes:

- To update, stop the service (`sudo systemctl stop printpad`), copy the new build over `/opt/printpad`, fix the owner as in step 3, and start it again.
- For SolidCraft designs in 3D and STL and 3MF downloads, set the full path to `solidcraft-cli` in **Settings**, or put it in `/usr/local/bin` or `/usr/bin`: a systemd service doesn't get your shell's PATH. The `printpad` user must be allowed to run it.
- Behind nginx, add `client_max_body_size 0;` to the site so large uploads aren't cut off at nginx's default 1 MB. PrintPad doesn't read `X-Forwarded-For`, so behind a proxy all sign-ins seem to come from the proxy, and too many failed attempts block everyone for a minute.

## Development

```bash
dotnet run --project src/Bergdahl.PrintPad.WebApp
dotnet test
```

See [AGENTS.md](AGENTS.md) for how the code is organised and the rules the UI follows.

## License

MIT, see [LICENSE](LICENSE).
