# Corral

A Kanban board for your coding agents. Each task card holds the Claude Code,
Codex or other agents you started for it, with their live status (working,
done, needs you), a Claude prompt-cache countdown and the PR and Jira links
they printed; agents you start anywhere else wait in an Inbox. Drag tasks through
your own columns, launch an agent for a task (optionally in a new git
worktree) or resume an ended Claude or Codex conversation, here or on another
machine; every action also has a key. The board fills Herdr's work area in
place of your terminals, and `cmd-shift-k` (or the Board button in the top
bar) flips between the two.

![Corral](preview.png)

Built on herdr-app 0.1.20 (a clone of its `main`, the 0.1.19 look).

## What you see

Herdr (main), unchanged: the sidebar (`sheet-side`: spaces, then agents with
their count in the Agents heading), the tab bar (`sheet-tabs`: tabs, +, and
Files and Changes at its right end), and the sheet, one rounded surface
(11px corners on `chrome`) that holds the active tab, with pane headers
(`sheet-pane`) showing each pane's folder and branch, and the Files /
Changes panel beside it. No status row. Main's Settings › Look options
(pane gaps, sidebar button, space marks, helpers) are the layout's own, so
they show for corral too, saved under `settings.json`'s `layouts.corral`.
Plus:

- A **Board button** at the top bar's right end, beside Files and Changes
  and drawn like them (28px tall, 9px side padding, radius 7, 12.5px text,
  a 14px layers icon; `muted` on the bar's `chrome`, `hover` on hover,
  centred in the bar's bottom 35px like the tabs): "Board", or "Terminals"
  on `selected` while the board shows; a badge in the blocked color (20%
  fill) counting agents that need you or are done and unseen.
  It starts right after Changes (the tabs' own right padding is the gap);
  the rest of its 124px block is room for "Terminals" and the badge.
- The sheet's left part (where main shows the active tab) is a stack of
  two views: the active tab, as in main, and the Corral Board
  (`corral-board/RECIPE.md`). The Files / Changes panel stays beside either.

## How it behaves

- The Board button, or `cmd-shift-k`, flips between terminals and board. The board
  takes the keyboard when it shows; the focused terminal pane gets it back
  when it hides.
- Going to an agent from the board (click, `1`–`9`, launch, resume) flips back
  and focuses that agent.
- Everything else is Herdr (main).

## Built from

- `layouts/corral.json`: Herdr's shipped `layouts/main.json` (rewritten
  in the Herdr home on every start; what `layout.clone {name: "main", as:
  "corral"}` copies), with `cloned_from: {name: "main", version: "0.1.20"}`
  and two edits:
  - The `tabs` block (46px, `sheet-tabs`) becomes a `row` `top` (46px,
    `resizable: false`): `tabs` (weight 1, `window_drag`, unchanged) and
    `corral-toggle` (124px, `window_drag`, `{ "mod": "corral-board",
    "props": { "role": "pill" } }`).
  - The `main` block (the tab block, first child of `sheet`) is wrapped in a
    `stack` `corral-view` (`active: "main"`): child `main` (unchanged, so
    main's options still reach it by id) and child `board` (`{ "mod":
    "corral-board" }`).
- `keys.json`: `"layout:corral": { "cmd-shift-k": "corral-board.toggle" }`
  (reaches the Board button's copy of the mod: Herdr sends `<mod>.<command>`
  only to copies on screen, and the board copy is hidden while terminals show) and `"global": { "cmd-shift-k":
  "mod.open:corral-board" }` (the board as a window in other layouts).
- Mods: `corral-board` (in this repo at `corral-board/mods/corral-board`; it
  installs as `mods/corral-board`), plus Herdr's own `sheet-side`,
  `sheet-tabs`, `sheet-pane`, `files`, `changes` (and the icons in
  `workspace-chrome`).

## Watch out

- **A block clips what leaves it.** Pulling the Board button left with a
  negative margin (`ml(-10)`) to match the Files–Changes spacing cut off the
  pill's left padding: its hover and `selected` fill started at the icon.
  Keep the pill inside `corral-toggle`.
- The clone stops following updates to Herdr's `main`; when a new Herdr
  changes `main`, start again from its `layouts/main.json` and redo the two
  edits above: `scripts/rebuild-layout.py` does both (it stops on an assert
  if main changed shape; fix the edit there). Diff the result against main:
  only `cloned_from`, `top` and `corral-view` may differ.
- Keep the ids `main`, `sheet`, `panel`, `panel-body`, `tabs`, `sidebar` and
  `sheet-left-margin`: main's options (`set` by id) and `sheet-tabs` /
  `sheet-side` (`layout.show`/`hide`/`select`/`resize` by id) find them.
- The sheet's rounded corners switch off if anything inside it gets its own
  radius, border or shadow: the board's root stays square.
- `sheet-tabs` measures its own block, so it knows nothing of the Board
  button; where it draws window buttons (Linux, Windows) they sit left of
  the Board button, not at the window's edge.
- `cmd-shift-k` is macOS; on Linux and Windows use `ctrl-shift-k`.
- A mod reload (or switching layouts) shows the terminals again.

## Done when

- `layout.switch {name: "corral"}` shows main plus the Board button; the button flips to
  the board and back; `cmd-shift-k` does the same, keyboard included.
- In the `main` layout, `cmd-shift-k` opens the board as a window and closes
  it.
