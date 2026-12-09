# Violifuse Hub

A standalone desktop app to install, update, start and stop image-generation apps (ComfyUI, Fooocus, SwarmUI, InvokeAI, XenoViolet,
SD.Next, Automatic1111, Pinokio apps and Hugging Face Spaces), share one model folder and one outputs folder between them, and shrink dependency-heavy installs such as Pinokio's.

**Status: 30 recipes (every Stability Matrix package and trainer, plus Pinokio apps through a converter).** 12 are tested on this PC, 16 are
marked "not tested yet" and 2 are unsupported. Each app has a package manager, a terminal and launch options;
Comfy Desktop installs can be added and run from the Hub.
Each app is sealed in its own folder; Python, the package cache and .NET come from Violifuse's own runtimes or this computer's, chosen in Settings.
The Pictures screen is the shared output library: gallery and crop.

## Run

```
npm test                                    # engine + shared kit tests (no network)
node engine/cli.mjs recipes | scan | list   # the engine from a terminal
npx electron .                              # the desktop app (or any Electron 44 binary: electron.exe .)
npm run launch                              # same, and installs what is missing on the first run
npm run package:win                         # dist/Violifuse-Hub-Setup-<version>.exe (per-user, no admin)
npm run build:launcher                      # dist/Violifuse-Hub-Launcher.exe (opens the app from this folder)
```

## Install

Run `Violifuse-Hub-Setup-<version>.exe`. It installs for the current user only (no administrator rights) into
the per-user Programs folder (`Violifuse Hub`), adds a Start Menu and desktop shortcut and an uninstaller, and opens the Hub.
Every start opens the launch window first: Git, uv, Python, the Hub's folders and updates, each with its fix, then **Enter**
(never blocked). Uninstalling keeps your apps, models, pictures and settings.

Needs `git` and `uv` on PATH. Each app gets its own folder and its own environment; nothing global changes. SwarmUI's .NET 8 SDK is
downloaded into the runtimes folder when it is first installed.
Hub data (list of apps, settings, logs) lives in `%APPDATA%\Violifuse Hub` (`VIOLIFUSE_DATA_DIR` overrides).

| Part | What |
|---|---|
| `recipes/*.json` | One file per app: repo, pinned version, Python, PyTorch, install steps, launch, how it takes shared models and pictures |
| `engine/hub.mjs` | Install, adopt, scan, start on a leased port, health wait, stop the exact process tree |
| `engine/runtime.mjs` | The sealed environment each app starts in; Violifuse or system Python, shared uv cache, private .NET |
| `engine/pinokio.mjs` | Reads a Pinokio app's scripts (never runs them) and writes a recipe without Node, Conda or extra torch |
| `engine/appconfig.mjs` | Writes model and picture folders into an app's own settings file (JSON, SwarmUI FDS) |
| `engine/pngtext.mjs` | Carries a PNG's prompt and workflow into a crop (SVIG's chunk code) |
| `engine/cli.mjs` | The same from a terminal |
| `app/` | Electron window: My apps, Install (with Pinokio apps), Find installs, Pictures (gallery and crop), Settings (folders, runtimes, variables) |
| `shared/` | Ports, Stability Matrix detection, profiles, hardware fit (shared kit) |

Not the same as VioletComfy OS (ComfyUI only) or the planned VIOLINET ecosystem manager.

MIT licence (`LICENSE`), by VIOLINET Tech. Branches: `dev` is work and testing, `master` is the release and is updated second.

## Also in the Hub

- **Disks:** every app card on Install has a Disk list with free space; Settings sets the disk for new apps.
- **Find and migrate:** on each app card, pick the folder or program file of a copy you already have. Use it where it is, or copy it onto a Hub disk (models and pictures stay in the old folder).
- **Packages:** each app's Python packages through uv, and Node packages through npm where it has a web interface. Git, uv and Node.js are on Dependencies.
- **Launch options as buttons:** on each app card, VRAM mode, attention, precision, preview and the like are buttons (ComfyUI, Forge, AUTOMATIC1111, Fooocus, SD.Next); anything else the app has is kept and can be removed, or added in a field. A Comfy Desktop install can be synced: the Hub takes Desktop's options, and each button press is written back to Desktop's own list (never while Desktop is open; its port is kept; one backup is made).
- **Comfy Desktop installs:** Dependencies lists each of its installs and connects them (or all at once) to My apps.
- **Memory:** ComfyRAM Manager (free VRAM and RAM, Ctrl+Alt+F, security scan).
- **Hub agent:** ask about any app or why an install or environment fails. It reads the apps' read-me files and, if ticked, that app's scan, packages and log. Ollama on this computer by default; it runs nothing itself. Agent troubleshooting: use Scan, Fix errors, Rebuild environment, then Log.
