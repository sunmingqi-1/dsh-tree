<p align="center">
  <img src="icon.svg" width="72" height="72" alt="Study Tree" />
</p>

<h1 align="center">Study Tree</h1>

<p align="center">
  <strong>Branching knowledge maps and interactive code call graphs (Codemap) for DeepSeek Harness.</strong>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · English · <a href="https://github.com/sunmingqi-1/dsh-tree/releases">Releases</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DSH-0.2.2--rc.5-1d2230?style=flat-square" alt="DSH 0.2.2-rc.5" />
  <img src="https://img.shields.io/badge/Storage-Single%20Session%20JSONL-253b83?style=flat-square" alt="Single Session JSONL" />
  <img src="https://img.shields.io/badge/Canvas-Knowledge%20Map%20%2B%20Codemap-2f9e7f?style=flat-square" alt="Knowledge Map + Codemap" />
</p>

<p align="center">
  <img src="docs/assets/study-tree-demo.gif" alt="DSH recording showing a follow-up from selected text, a return to the main path, and Markdown and code cards" />
</p>

<p align="center">
  <sub>Recorded in DSH 0.2.2-rc.5 with sample model responses.</sub>
</p>

---

## Why learning & reading code need a canvas

A linear chat forces main topics, side questions, notes, and code jumps onto a single scroll bar. You lose track of where a detour began—and when exploring an unfamiliar codebase, jumping across dozens of functions quickly destroys your mental map.

**Study Tree** upgrades DeepSeek Harness sessions into a two-layer infinite canvas:

- **Knowledge Map**: Branch from any answer or highlighted phrase, explore a tangent, then return to the main thread. Compact concept cards give an instant bird's-eye overview; double-click any card to expand the full conversation in place.
- **Codemap**: Spawn an interactive call-graph sub-canvas from any study node. Each function card shows **distilled skeleton code with real control flow**, **line-level outgoing call edges**, and **concrete runtime input/output examples**—all editable manually or surgically patched by AI.

---

## Key Features

### 1. Branching Knowledge Map

| Feature | Description |
| :--- | :--- |
| **Overview / Full View & Semantic Zoom** | Switch between compact overview cards and expanded full-text cards; zoom out smoothly to focus on titles and structure. |
| **Directional Branching** | Direct follow-ups and toolbar material cards extend **downward**; text-selection follow-ups and excerpt cards branch **to the right**. |
| **Four Native Card Types** | **Q&A cards** (with auto-saved in-card notes), **Markdown cards**, **code cards**, and **Codemap entry cards** live together in one tree. |
| **Folding & Undoable Delete** | Collapse or expand any subtree; delete branches with instant one-click **Undo**. |
| **Path Export** | Export any ancestor path as original replies, notes, or combined Markdown (Codemaps export as Mermaid flowcharts plus concrete I/O tables). |

### 2. Interactive Codemap

When learning a codebase, what matters most is the **call skeleton** and **concrete values flowing through each function**, not hundreds of lines of boilerplate.

```text
┌─ ● assembleHost()                         ENTRY ┐
│  HostBootstrap · host.ts:42                     │
├─────────────────────────────────────────────────┤
│ 1 │ const cfg = loadProfile(profile)        → ●─┼──→ loadProfile()
│ 2 │ for (const layer of cfg.layers) {           │
│ 3 │   if (layer.disabled) continue              │
│ 4 │   mountPlugin(ctx, layer)               → ●─┼──→ mountPlugin()
│ 5 │ }                                           │
│ 6 │ return ctx.start()                      → ●─┼──→ ctx.start()
└───┴─────────────────────────────────────────────┘
```

- **Distilled Skeleton Code**: Grounded in real workspace source files, each node displays 3–10 lines of simplified code that strip logging and boilerplate while preserving real `if / else`, `for / while`, `try / catch`, and `await` control flow.
- **Line-Level Edges & 3-Way Highlighting**: Outgoing arrows originate directly from the calling code line and land on the target function's header. Hovering a line, hovering an edge, or selecting a target highlights the exact call chain across cards.
- **Concrete Runtime Examples**: Inspect and edit concrete runtime parameter and return values in the floating inspector, or click **AI Fill Examples** to populate them from real code.
- **Surgical Editing & AI Drill-Down**: Edit skeleton lines directly (stable line IDs preserve existing edges), rewire connections, resize cards, collapse functions into black boxes, or run targeted **AI drill-down** / **AI patch** on any single line or function.

---

## One session file holds the whole tree

Study Tree is a native DeepSeek Harness plugin with zero external database:

- One study tree maps to one DSH Session. Turns, note revisions, Markdown/code cards, Codemap graphs, and parent links are all recorded in a single append-only Session JSONL log.
- Reopening a session reconstructs the full tree. Asking a follow-up from an earlier node inherits only that node's ancestor path as conversation context, keeping sibling branches isolated.

---

## Quick Install

Targets **DSH Desktop `0.2.2-rc.5`**.

### Install from a built package

Once you have `dsh-study-tree-0.9.0-rc.1.tgz`, quit DSH, install via the CLI, and reopen the app:

```powershell
dsh plugin --profile desktop add (Resolve-Path './dsh-study-tree-0.9.0-rc.1.tgz').Path
```

Choose **Start with a study canvas** on the new session screen. Your existing DSH models and credentials work out of the box.

### Plugin Marketplace Index

Enable **Plugins → Experimental Plugins → Custom Plugin Index**, add an index source under **Discover → Add Index Source**, and search for `dsh-study-tree`. Public marketplace indexes and installers are not published yet; see [Releases](https://github.com/sunmingqi-1/dsh-tree/releases).

---

## Development

```powershell
# Install dependencies
npm install

# Build client bundle and host runtime patches
npm run build

# Run the test suite
npm test
```

To test locally in an isolated Web profile without touching your desktop profile:

```powershell
dsh --profile web-dev --from-default-profile web
dsh plugin --profile web-dev add "link:$(Resolve-Path '.')"
dsh --profile web-dev --port 3099
```
