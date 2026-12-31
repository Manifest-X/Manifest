# mnfst-run

Zero-dependency dev server for Manifest projects, with live reload and an optional edit bar.

## Usage

Each command takes an exact version in place of `<version>`, so the same code runs every time. `npm view mnfst-run version` prints the current one.

```bash
npx mnfst-run@<version> [dir] [--port 5001] [--edit]
```

It serves `dir` (default: the current folder) on `127.0.0.1` only, and prints one line when ready:

```
my-project running at http://localhost:5001
```

Needs Node 18 or later. `npx mnfst-run@<version> --help` prints the full reference.

## Flags

| Flag | What it does |
| --- | --- |
| `--port N`, `-p N` | Preferred port (default: `PORT`, then 5001). The next free port is used if it is taken. |
| `--edit` | Turns on editing (see below). Off by default. |
| `--open`, `--no-open` | Open a browser tab on start, or don't. Off by default under CI and Claude Code. |
| `--idle-shutdown N` | Exit N seconds after the last preview tab closes (default 30). |
| `--no-idle-shutdown` | Keep running with no tabs open. |
| `--attach` | For preview panels that assign a port: joins the server already running for this folder instead of starting a second one. |
| `--list`, `-l` | Print every mnfst-run server running on this computer and exit. |
| `--help`, `-h` | Print the reference and exit. |

## Live reload

- A `.css` change swaps the stylesheet in place.
- A data file change (`.json`, `.csv`, `.yaml`, `.md`) refreshes local data sources in place.
- Anything else reloads the page.

A project whose root `index.html` has `<meta name="manifest:prerendered">` is served as separate pages. Otherwise unknown routes fall back to `index.html`. Missing assets answer 404, and dotfiles such as `.env` are never served.

## One server per folder

Starting mnfst-run in a folder that already has a server reuses it. It prints the line below and exits with code 0:

```
my-project already running at http://localhost:5001 (pid 12345, editing on, mnfst-run 1.0.43)
```

If you asked for `--edit` and the running server has editing off, it says so and exits with code 1. Stop that server (the pid is in the message) and start again. With `--attach` it says so and joins the running server anyway, so the page has no edit bar.

`GET /__mnfst_run__` answers `{ "name": "mnfst-run", "root", "pid", "edit", "version" }`.

## Editing (`--edit`)

`--edit` (or `MNFST_EDIT=1`) adds an edit bar to every page in the preview. Changes made with the bar are saved straight to the project's files on this computer: pages, components, data and content files, the theme stylesheet, `manifest.json`, and files you upload or fonts you add. Nothing is published.

- It only writes inside the served folder, and never to hidden paths or `node_modules`.
- The edit addresses (`/__edit/*`) only answer requests from the preview's own pages.
- Use version control, so any change can be reviewed or undone.

The bar reaches the network for these things: Google Fonts (the list, samples, and font files) when you use the font menu, Iconify for icon search and icons, jsDelivr for the emoji list, the project's own staging or live address to read its plan when the project is hosted on Manifest, the feedback form when you send it, and anonymous usage stats.

### Usage stats

With editing on, the bar counts how it is used: per-day totals of minutes, sessions, and action names, with the mnfst-run version, operating system, browser, language, the kind of client that started it, and a random id made on this computer. No project content, file names, or account details are included. One summary for each day you use it is sent to `api.manifestx.dev` after that day ends.

Turn it off in the bar's options menu ("Share anonymous usage stats"), or with `DO_NOT_TRACK=1` or `MANIFEST_TELEMETRY=0`. It is always off under `CI`. Turning it off deletes the id and the counts.

The setting and the counts live in one file:

- macOS and Linux: `~/.config/manifest/editor.json` (or under `XDG_CONFIG_HOME`)
- Windows: `%APPDATA%\manifest\editor.json`

### For scripts and AI assistants

The bar sits in an open shadow root, so page queries don't see inside it. Stable hooks:

- Host element: `preview-edit-bar`
- Buttons inside its shadow root: `[data-act="preview"]`, `[data-act="edit"]`, `[data-act="menu"]`
- `html[data-preview-editing]` is present while Edit mode is on

Button labels follow the browser's language, so select by `data-act`, not by name. Check the page itself in Preview mode.

## Environment

| Variable | What it does |
| --- | --- |
| `PORT` | Preferred port when `--port` is not given. |
| `MNFST_EDIT=1` | Same as `--edit`. |
| `MNFST_EDITOR` | Command that opens a file from the edit bar. Falls back to `VISUAL`, `EDITOR`, then an installed editor. |
| `DO_NOT_TRACK=1`, `MANIFEST_TELEMETRY=0` | Turn off usage stats. |
| `.env` in the served folder | `PUBLIC_` variables are given to the page as `window.env`. The rest stay on the server. |
