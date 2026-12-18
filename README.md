# Brain Graph 3D

An Obsidian plugin that shows your vault as a round, glowing 3D "brain". Every folder (or
project) is its own coloured patch of notes on a sphere, links are drawn between notes, and
small electric signals fire along those links. Click a note to see what it links to without
leaving the graph.

![Overview](docs/screenshot-overview.png)

*Screenshots use a made-up demo vault (`scripts/make-demo-vault.mjs`).*

## Install

### With BRAT (easiest, gets updates)

1. In Obsidian, install and enable the community plugin **BRAT** (Obsidian42 - BRAT).
2. Run the command **BRAT: Add a beta plugin for testing** and paste
   `https://github.com/ianmuico/obsidian-3d-graph`.
3. Enable **Brain Graph 3D** under **Settings → Community plugins**.

### Manual

1. Download `main.js`, `manifest.json` and `styles.css` from the
   [latest release](https://github.com/ianmuico/obsidian-3d-graph/releases/latest).
2. Copy them into `<your vault>/.obsidian/plugins/vault-depth-graph/` (create the folder).
3. In Obsidian: **Settings → Community plugins**, turn off Restricted mode if needed,
   press the refresh icon and enable **Brain Graph 3D**.

### Upgrading from 1.0.0 or 1.0.1

The plugin id changed to `vault-depth-graph` in 1.0.2 (Obsidian ids may only use letters
and hyphens). Install 1.0.2 as above, copy `data.json` from the old
`.obsidian/plugins/brain-graph-3d/` folder into the new one to keep your settings, then
delete the old folder. BRAT users: remove the old entry and add the repo again.

## Open it

- Click the **orbit icon** in the left ribbon, or
- Command palette (Cmd/Ctrl+P) → **Brain Graph 3D: Open 3D graph**.

Drag to rotate, scroll to zoom. Click a note to open the side drawer; Esc or a click on
empty space closes it.

## What it does

- **One round brain.** Every note sits on the surface of one sphere. Each group owns a
  coloured patch sized by its note count, with a small gap between groups.
- **Groups come from folders.** By default every top-level folder is one group; top-level
  notes and folders starting with `_` go in **Other**. Set **Area folders** (below) to split
  a folder like `Projects/` into one group per subfolder.
- **Size = links.** A note's size follows its number of links, so hubs stand out.
- **Signals.** Pulses with a comet tail cross links; the selected note fires about once a
  second.
- **Drawer.** Clicking a note dims everything else and lists its linked notes, with an
  **Open note** button.
- **Open issues.** A note inside an `issues/` folder whose `- Status:` line doesn't start
  with `fixed` counts as an open issue (shown in red in the header).
- **Activity.** Notes you or a sync create or edit light up for a while. Tools can also
  report notes they read (see [Activity file](#activity-file)).
- **Read-only.** The plugin never writes to your notes.

| Drawer open | Settings panel |
|---|---|
| ![Drawer](docs/screenshot-drawer.png) | ![Settings](docs/screenshot-settings.png) |

## Settings

All settings apply live and are saved. Sliders and toggles are also behind the
**Settings** button inside the view.

| Setting | Effect |
|---|---|
| Node size | Scale of every node (size still follows link count) |
| Line thickness | Link width in pixels |
| Signal speed | How fast signals cross a link |
| Signal density | How many background signals fire (0 = off) |
| Trail length | Length of the fading tail behind each signal |
| Node spacing within a cluster | Distance between neighbouring notes |
| Gap between clusters | Empty gap between neighbouring groups (0 = touching) |
| Shell thickness | Depth of the surface layer (0 = every note exactly on the sphere) |
| Cluster pull | 1 keeps notes in their slot; lower lets links pull neighbours together |
| Activity: how long a touched note stays lit | Seconds a read or edited note stays highlighted |
| Auto-rotate | Slow spin |
| Show log notes | Show/hide notes in `log/` folders and `_index` pages |
| Hide orphans | Hide notes with no links |
| **Area folders** | Optional, empty by default. One top-level folder per line, optionally with a colour: `Projects = #4f8dff`. Each subfolder of an area becomes its own group, an area's groups sit side by side, and the colour is used for notes directly in the area folder (grey if none). |
| **Hidden notes** | Optional, empty by default. Vault paths to leave out, one per line (for example a table-of-contents note such as `Home.md`). |

## Activity file

The plugin polls `<vault>/.obsidian/plugins/vault-depth-graph/activity.jsonl` every 1.5 s.
Any tool (for example an AI agent) can append one JSON object per line to light a note up:

```json
{"path": "Projects/Apollo/status.md", "ts": 1765000000000, "kind": "read"}
```

`path` is vault-relative (`.md` optional), `ts` is milliseconds, `kind` is `read` or
`write`. `scripts/graph-touch.sh` appends these lines for you:

```sh
export GRAPH_VAULT=/path/to/vault
scripts/graph-touch.sh "Projects/Apollo/status.md"
scripts/graph-touch.sh -w "Projects/Apollo/decisions.md"   # report a write
# custom config folder? also set GRAPH_CONFIG_DIR (default .obsidian)
```

## Develop

```sh
npm install
npm run build     # type-check, then bundle to main.js
npm test          # unit tests
npm run lint      # Obsidian's eslint rules (eslint-plugin-obsidianmd)
npm run dev       # rebuild main.js on save
```

Screenshot harness (renders the graph in a normal browser, no Obsidian needed):

```sh
node scripts/make-demo-vault.mjs /tmp/demo-vault
node scripts/export-vault.mjs /tmp/demo-vault   # writes harness/graph.json (git-ignored)
npm run harness                                 # bundles harness/harness.js
python3 -m http.server 8765                     # then open http://localhost:8765/harness/index.html?still
```

## License

[MIT](LICENSE)
