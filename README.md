# herdr-corral

My setup for the [Herdr app](https://herdr.dev): a Kanban board where your
tasks hold the coding agents you start for them, packaged as a layout plus
small mods. Each mod works on its own.

![Corral Board with a demo board](preview.png)

- **Corral Board** (`corral-board/`): your own columns and tasks; each
  task holds its agents with their Herdr status, a Claude prompt-cache
  countdown and the PR and Jira links they printed, its own links, and what it
  waits for with a day to check again (due cards show up in a "Check now" row); an Inbox of agents not on a task
  yet; drag and drop; launch an agent from a task (optionally in a new git
  worktree) or resume an ended Claude or Codex one, here or on another
  machine; undo, redo and an archive view; keyboard-driven too (`?` on the board).
- **Corral layout** (`layouts/corral.json`): Herdr's main window with the
  board one key (`cmd-shift-k`) or one click away.

Status: `0.1.22`, in daily use. Built on herdr-app 0.1.20. Not yet tried: a
Claude agent on another machine (its cache countdown and resume; Codex there
works).

## Use the whole setup

Ask your agent in Herdr: "add the layout from github.com/martinkozle/herdr-corral".
It copies `layouts/corral.json` and `corral-board/mods/corral-board` (into
Herdr's `mods/`), merges `keys.json`
into yours, and switches to the `corral` layout. `ctrl-shift-l` switches
back.

## Take a piece

Each mod has its own top-level folder with a `RECIPE.md`, a preview and the
mod under `mods/`:

- `corral-board/`: in any layout, `cmd-shift-k` (`mod.open:corral-board`)
  opens it as a window.

If the files don't work on your Herdr version, have your agent rebuild from the
`RECIPE.md`. The recipes are the source of truth; the code is one build of them.

## The `corral` command

For your agents (and you): read the board and change it from a terminal. An
agent can see which task it is on, note its results, move its card, or start
other agents for other tasks.

```sh
corral ls                               # tasks by column, with their agents' status
corral me                               # the task of the agent that runs it
corral note me "PR is up, waiting for review"
corral move me Waiting --for "Ana: review PR 12" --until fri   # what it waits for, when to check
corral ls --due                         # cards to look at again today
corral link me https://github.com/o/web-app/pull/12   # on the card, on purpose
corral start "Fix login" "Look at the login bug"   # a new agent, in a new tab
corral changes                          # what is different since it last asked
corral log --since 2d                   # who changed what, you included
```

The card says who changed it, and `u` on the board takes it back. It can't
delete a task or overwrite notes. With `corral` installed, the board's launch
form starts the first message with where the agent finds its card; edit or clear
it as you like. `corral --help` lists everything;
`corral --skill` prints the manual for agents.

To install it, link it into a folder on your PATH (it needs Python 3.9 or
later, which macOS's developer tools bring):

```sh
ln -s "$PWD/corral-board/bin/corral" ~/.local/bin/corral
```

Then tell your agents about it, for example in your `CLAUDE.md` or `AGENTS.md`:
"My task board: run `corral --skill`."

## What it touches

The board runs `herdr-app` and `hc` (to start agents, label their
terminals and read their screens for PR and Jira links), `git` (only for a new
worktree), `open`/`xdg-open` (a link you click), and `find`, `tail`, `ls`,
`rm`, `mkdir`, `ps`, `wc`, `grep`, `printenv` (here and on machines with
agents on the board). `ln`, `readlink`, `sh`, `cat` and `mv` handle the lock file that keeps
two saves apart and the log. It reads Codex's `~/.codex/sessions/` too. It reads Claude Code's
`~/.claude/sessions/` and `~/.claude/projects/` (for the cache countdown and
resume) and keeps its data in `~/.config/herdr-app/corral/` (`board.json`,
its last 50 versions and the first of each day for 30 days in `backups/`, `log.jsonl` with who changed what (never a
note's text or what a card waits for), and `board.lock` during a save). Its only network use: if GitHub's
`gh` is installed and logged in, it asks GitHub (as you) every few minutes
whether the board's github.com PRs are open, draft, merged or closed.
The `corral` command runs only `hc`, `herdr-app` and `ps`, reads the same Claude
folders (when you ask for `--talk`, `--activity`, `--stale` or `resume`), and
writes only in that folder.

Undo (`u`) and redo (`U`) cover every change since the board window opened, yours
and your agents'. For anything older, restore a file from `corral/backups/` over `board.json` (or
ask your agent to); the board reloads by itself.

## Developing

Herdr's hot reload doesn't follow a symlinked mod folder, so edit here and run
`scripts/dev-sync.sh`: it copies each `*/mods/*` into `~/.config/herdr-app/mods/` and
runs `herdr-app check`, and copies `layouts/*.json` into `~/.config/herdr-app/layouts/`
(no check for layouts: `herdr-app status` lists their errors). A copy of the
`corral` command in `~/.local/bin` is refreshed too, never made. Bump `BUILD` in `main.js` on every change; the board's
header shows which build is running. Render errors only show in the window, so
look at it (`herdr-app shot`). `python3 -m unittest discover tests` tests the
`corral` command and the board's saves, without touching your board.

## Later

- Focus: the picked agent's terminal beside the board (left or right, your
  choice), to answer it without flipping away. Optional.
- `corral-agents`: Herdr's agents list plus a cache-warmth sort and task
  names. Experimental, may never ship.
- Resume for OpenCode; a cache countdown for Codex and OpenCode, if they ever
  state their cache lifetime.

## License

MIT (`LICENSE`).
