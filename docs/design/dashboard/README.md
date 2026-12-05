# Dashboard design

This is the reference design for the local dashboard (`nightshift dashboard`, http://127.0.0.1:4777). It was made in a design canvas and is the source of truth for the dashboard's look. The work to build it is split into Notion tasks that each name the file to follow.

| File | What it shows |
|---|---|
| `Header.dc.html` | The header shared by every tab: logo, tabs, run-status pill, Run now, who does each job, last tick, log stream, the toast after Run now |
| `Main.dc.html` | Overview tab (the morning view) |
| `Board.dc.html` | Board tab (the kanban mirrored from Notion) |
| `Settings.dc.html` | Settings tab (section nav on the left, form cards, sticky save bar) |
| `States.dc.html` | Variants: run in progress, agent paused at its limit, Notion unreachable, first day (empty), toast, agent status |

## How to read the files

They are design-canvas components, not code to ship:

- The markup inside `<x-dc>` is the layout. Inline `style="…"` holds the exact sizes, colors and spacing.
- `{{name}}` is a template hole filled from `renderVals()` in the `<script type="text/x-dc">` block at the bottom, where the sample data is.
- `<sc-for>` repeats, `<sc-if>` shows a branch, `<dc-import>` includes another file (the header).
- `support.js` and the Google Fonts link exist only for the canvas.

Rebuild the look in the dashboard's own plain HTML, CSS and JavaScript. Don't copy the canvas runtime, don't load anything from a CDN or Google Fonts (use the local font files), and keep real data in place of the sample data.

## Tokens

| Token | Value | Use |
|---|---|---|
| `--bg` | `#020305` | Page background |
| `--bg-2` | `#07080a` / `#0b0c0e` | Inset areas, log, inputs |
| `--panel` | `#101114` | Cards and panels |
| `--panel-2` | `#15161a` / `#15171b` / `#1b1d22` | Raised rows, hover |
| `--line` | `#25272c` | 1px hairlines |
| `--line-2` | `#2c2e34` | Stronger borders, inputs |
| `--text` | `#f2f2f3` / `#e8e8ea` | Primary text |
| `--text-2` | `#c9cad0` | Secondary text |
| `--muted` | `#8a8b93` | Labels, meta |
| `--accent` | `#edbd86` | Amber: needs you, paused, Run now, P1 |
| `--ok` | `#43b581` | Ready for review, available, live dot |
| `--bad` | `#d45b5b` / `#e06a6a` | Failed, blocked reason |
| `--link` | `#4a8fe8` | Links, active tab |

Fonts: **Inter** for UI text, **JetBrains Mono** for keys (NS-27), numbers, times, commands, logs and small uppercase labels. Both are in `site/fonts/` (variable woff2, OFL); copy them for the dashboard rather than fetching them.

Spacing is on an 8px grid, radii are 8–12px, no heavy shadows or gradients. Motion is small (breathing live dot, soft pulse on the running card, numbers that tick) and switched off under `prefers-reduced-motion`.
