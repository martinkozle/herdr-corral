# Corral Board

A Kanban board for your own tasks, each holding the coding agents you started
for it. You move tasks through your columns by dragging; each agent's Herdr
status and its Claude prompt-cache countdown show on the card, so you can see
at a glance which agent to answer before its cache goes cold. Agents you start
anywhere in Herdr wait in an Inbox until you give them a task.

![Corral Board](preview.png)

Built and used on herdr-app 0.1.20 / hc 0.1.23 (build `0.1.22`).

## What you see

One full-size view on `canvas`, top to bottom:

- **Header** (40px, `chrome`, bottom `border`): "Corral" (13px semibold), the
  build (`0.1.22`, 10.5px `dim`), a ⌨ mark (`accent` while the board has the
  keyboard, faint `dim` when a click is needed first), the filter field
  (180px, "Filter tasks ( / )": its key is in the placeholder), then on the right "+ Task", "?" (lit
  while the key help shows), and "← Terminals" (corral layout) or "Close"
  (window).
- **Next up** (34px, `chrome`, bottom `border`), only while some Claude agent
  waits for you (idle, done or blocked) with a warm cache: "Next up" (11px
  `dim`), then one chip per such agent, soonest expiry first: space tile, the
  task's name (else the agent's), status, cache badge. A click goes to the
  agent.
- **Check now** (under Next up, the same look), only while a card's date has
  come: "Check now", then one chip per such card, oldest date first: space tile,
  title, its date ("check today", "was due 3 Jan (2d ago)") in `blocked`. A click selects
  the card and scrolls to it, clearing a filter that hides it; it never moves
  the card.
- **Columns**, 320px wide, 10px apart, starting 10px in. Each scrolls
  vertically on its own; the row of columns scrolls sideways. Both scrolls
  are the board's own offsets, not native scroll areas (see Watch out). After
  a key, the selected column (or the one a moved task lands in) scrolls fully
  into view, with 10px to spare, and the selected card scrolls into view
  within its column (a card taller than the column: its top; a new task's
  draft: the column's top); a key typed into a text box doesn't scroll the
  card. The card reveal holds for 400ms, so a key that grows the card (`a`,
  `i`, `enter`) shows it at its new height; a click or a wheel scroll in
  that time ends it. A click doesn't scroll (the board would jump under the
  mouse as a drag starts).
  - **Column header** (32px): name (12px medium `muted`, `foreground` on the
    selected column; a long one is cut), task count (11px `dim`), then "⋯"
    (column menu) and "+" (new task). The Done column also has "Clear" while
    it holds tasks.
  - **Selected empty column:** a dashed `accent` box, "Empty · n to add a
    task" ("No match · esc clears the filter" while a filter is on).
  - **Inbox** is always first: no menu, no "+", can't be moved or deleted.
- **Default columns:** To do · In progress · Waiting · Parked · Done.
- **Task card** (`surface` under a layer of `foreground` at `0f` (6%), so it
  stands out from the canvas in dark and light themes; 1px `input` border, one
  step stronger than `border`; radius 8; 14px apart, well over the 6px between
  a card's parts; `accent` border when selected):
  - **Title band** across the card's full width, with its top corners
    (`foreground` at `12` (7%) on top of the fill, 10px side and 7px top and
    bottom padding), so each card starts with a header: the title (13px medium,
    wraps), then on the right: pencil (rename), "+" (launch an agent), "⋯"
    (Archive, Delete). Everything below has 10px padding (8px under the band).
  - **The card's own links**, only when it has some: chips that wrap in a row
    under the title band, each with a "×" (visible while the pointer is on the card).
  - **What it waits for**, only when set (11.5px, `foreground` at 80%): "Ana: re-review PR
    12 · waiting 12d · check 5 Jan (in 14d)": the reason, how long it has waited, when to look
    again. "check today" on the day, "check was 3 Jan (2d ago)" after it. A date alone on
    a card outside Waiting is a deadline: "by 31 Dec (in 9d)", "due today",
    "was due 31 Dec (yesterday)". A date over 300 days away has its year. Once **due** the date is in
    `blocked`, semibold, and the card has a 3px `blocked` bar down its left side
    (not animated). In Waiting without a reason: a faint "Waiting for… (w)" on
    the selected card only (its room is always kept).
  - Notes: a faint box under those (`background` at 50%), "Add notes…"
    when empty, the text in `foreground` at 80% otherwise, over the box's whole width (the
    `i` hint sits in its corner). Always shown.
  - **Who changed it:** when an agent last changed the task with the `corral`
    command, a line under the notes (10.5px `dim`): "Claude Code (t4) moved it
    from To do · 5m". It goes after 24h, or when you move the card.
  - Agent rows, live ones first, then ended ones. Each row is its own block
    (6px radius, `foreground` at 4% for live rows, untinted for ended), 4px
    apart:
    - left: its number (1–9, a faint hint), the program icon (14px);
    - middle: the agent's name (12px, wraps in full), and under it the
      space's tile (13px square, its first letter on its color) and name
      (10.5px `dim`);
    - right, stacked: the status, and under it the cache badge; then "×".
  - **Ended** rows: name in `dim`, "ended" on the right. An ended Claude or
    Codex agent whose session is known instead shows "↻ resume" and a dashed
    `border` border, fainter than the card's own.
- **Inbox card**: a dashed-looking card (`background`, `input` border) with
  the agent's name, its icon, space tile and name, cache badge and status.
- **Status** (as in Herdr's agents list): working = a 12px ring spinning in
  `working`; blocked = a "Needs you" pill (`blocked` on 15% `blocked`) with
  Claude's reason as a tooltip ("input needed"); done = a 7px `done` dot; idle
  = a 7px `idle` ring.
- **Cache badge** (Claude agents only): minutes left ("47m", "<1m") on a pill
  whose color follows the share of the cache's own lifetime left: full =
  `ansi2`, half = `ansi3`, none = `ansi1` (pill at 20%, text full). Expired:
  "cold" in `dim`, no pill. Unknown: nothing.
- **Key hints:** faint letters inside their buttons (pencil `e`, "+" `a`,
  column "+" `n`, notes `i`, agent numbers). They show only on the selected
  card (the keys act on it) and the selected column; a hovered card shows its
  buttons without letters. Hidden ones keep their space.
- **Bottom bar** (36px, `chrome`), only when needed: a confirmation ("Delete
  …?" Yes (y) / No (n), "Don't ask again" on Move to Done), the "Move to:"
  list (columns 1–9), the card's links by number (`p`), or a note ("Move its tasks first."). A click anywhere
  else answers a question no. A change that couldn't be saved is said in a bar
  of its own above it (`blocked` on 13% `blocked`): "Couldn't save that change:
  the board was busy. Try again." OK or the next key closes it. **Key help** (`?`): a panel in its place, the
  keys in four groups (Move, Tasks, Agents, Board); any key closes it.

## How it behaves

- **Tasks and agents are separate.** Agent status is Herdr's, and no status
  ever moves a task. A task's column changes when you move it, or when an
  agent runs `corral move`; the card then says who did, and undo takes it back.
- **Inbox:** every Herdr agent in no task. Not stored: an entry disappears
  when its agent ends. Sub-agents never appear. Clicking an entry goes to the
  agent; renaming it (`e`) or dragging it to a column makes it a task.
- **Drag** (press, move 4px): a ghost card follows the pointer, the lifted
  card fades to 35%, and an `accent` line shows where it lands.
  - A task → a column: placed at the line.
  - An Inbox entry → a column: a new task holding that agent.
  - An Inbox entry or an agent row → the middle of a task card (the card
    lights up): the agent joins that task (leaving its old one).
  - An agent row → a column's empty space: a new task with it.
  - An agent row → the Inbox: it leaves its task.
  - A release never also counts as a click.
  - **Autoscroll:** while dragging, the pointer within 48px of the columns
    area's left or right side scrolls the board sideways; within 48px of the
    top or bottom of the column under it (its header counts as past the top),
    that column scrolls. The nearer the edge, the faster: 2 to 18px every
    16ms, full speed at or past the edge. It keeps going while the pointer is
    held still and stops at the scroll's end, when the pointer leaves the
    zone, on the drop, or when the board hides or closes. The drop line and a
    lit card follow what is under the pointer as the board moves; the ghost
    stays under the pointer.
  - **Leaving the board** mid-drag (into the Files/Changes panel, out of the
    window) doesn't end the drag: the ghost stays where the pointer left,
    the drop line stays on its last spot, and the board keeps scrolling the
    way the pointer left (the side of the board nearest its last position:
    left or right sideways, top or bottom the column it was over) at full
    speed, until that scroll's end. Back on the board with the left button
    still held, the drag carries on from there. Released outside (the board
    never hears that release), the first move back ends the drag: nothing
    drops, the card stays where it was. A press that hadn't become a drag
    yet ends on leaving, as before.
  - **Esc** ends a drag, nothing dropped.
- **Click** a card: select it. **Double-click** a title: rename. **Click** the
  notes: edit them in place, with Cancel and "Save ↵" and a "⇧↵ new line"
  hint; Enter saves, Shift+Enter is a new line, clicking away saves, Esc
  closes unchanged notes and asks "Discard your changes to the note?"
  otherwise. **Click** an agent row: go to it. **Click** a "↻ resume" row:
  resume it.
- **What a card waits for** (`w`, or a click on its line): edited in place, two
  boxes, "Waiting for…" and "Check again on…", with Cancel and "Save ↵". Enter in
  either saves both, ↓ and ↑ go from one to the other, clicking away saves, Esc
  closes them unchanged and asks "Discard what you typed?" otherwise. Emptying
  both takes it off.
  - **Dates** as typed: `2027-01-05`, `5 jan`, `jan 5` (the next such day),
    `today`, `tomorrow`, a weekday (the next one, never today), `+3d`, `+2w`.
    Months and weekdays by three letters or more, any case. Under the boxes the
    day it means ("Tue 5 Jan"). One that can't be read keeps the boxes open and
    says so.
  - **Into Waiting** by drag or `m` (an Inbox agent too), the card opens them at
    once; Enter on empty boxes just closes them. `H` / `L` don't: those keys are
    repeated to carry a card through columns.
  - **It ends** when the card leaves Waiting for any other column, and with a move
    to Done from anywhere. Other moves keep it (a deadline on a To do card goes
    along). Undo brings it back; an archived card keeps it.
  - **Waiting** is the column with id `others`, else one named "Waiting" (any
    case); with neither, nothing asks. Older boards keep their columns.
  - **Due** from its day on, by this computer's calendar, except in Done and the
    archive. It turns over at midnight with the 30s check.
- **Launch** ("+" or `a`): the card opens a form with a space and an agent
  dropdown (the task's last space; your first installed agent; or "Custom
  command…", a command field remembered for next time), and a first-message
  box (focused; "Use notes" copies the notes in). When the `corral` command is
  installed and the space is on this computer, the box starts with "Read your card
  first: `corral show <task id>` (manual: `corral --skill`). If no task follows,
  only tell me where it stands." and a new line, the cursor after it: type the
  task there, or press Enter to send it alone. It is plain text: changed or
  cleared, it stays as you left it, and an empty box sends no message. Every
  opening of the form starts over. By id, not `me`: the terminal is labelled only
  after it starts. Enter or "Launch ↵" starts
  a tab named after the task ("<title> 2", "3"… for later agents) in that
  space, sends the message if there is one, adds the agent to the task, and
  goes to it.
  - Keys: the message box has the keyboard; `esc` leaves it, then `s` / `p`
    open the space / agent picker (`j` `k`, `enter` picks, `esc` closes it),
    `w` toggles a new worktree, `i` goes back to the message,
    `enter` launches, `esc` closes the form. One control per row (space and agent, each under a small label; message;
    worktree), each with its faint key hint in one gutter on the left (hidden while typing). No separate key line: `esc` and the Launch ↵ button cover the rest.
  - **New worktree** (☐ checkbox, `w`): a branch field (Enter launches). The
    agent starts in a git worktree where Herdr's worktree mod keeps them,
    `~/.herdr/worktrees/<repo>/<branch, slashes as dashes>` (so that mod's
    open and remove find it), made from the space's folder (its first
    terminal's folder, else where it was made): an existing branch is checked
    out, a new one starts at that folder's HEAD; a checkout already at that
    path is reused. The tab stays in the chosen space. On another machine,
    git runs there.
- **Resume:** `claude --resume <session>` (Codex: `codex resume <session>`)
  in a new tab in the agent's old folder, on the machine it ran on (its old space, else a space on that
  machine; none open: a note says so); the row then follows the new agent.
  Refused, with a note, while the conversation runs in any terminal the board
  knows (whatever its label) or is being started, here, in another window or by
  `corral resume`. Until the new agent reports, its row says "starting…" (a
  minute at most) and can't be resumed.
- **When Herdr doesn't say whether a tab was made** (it answered too late, say),
  the agent may be running. The board says so instead of "try again": the launch
  form then launches again only after a `y` (Enter doesn't count), and the row
  can't be resumed for a minute and a half.
- **"×" on an agent row** (or `d`/`x` while it's picked): the agent leaves the
  task and goes back to the Inbox. Its terminal keeps running.
- **Column menu (⋯, or `c`):** Rename `r`, Move left `h`, Move right `l`,
  Add column before `b`, Add column after `a`, Delete column `d` (each
  letter works while the menu is open). Deleting a column that holds tasks,
  or the last column, is refused. A new column's name field: Esc (or an
  empty name) removes the column again.
- **Archive** (`x`, or ⋯): the task leaves the board into the file's archive.
  **Delete** (`d`, or ⋯) asks first, then also moves it there, marked
  `deleted` (dropped after 30 days). **Clear** archives everything in Done
  (asks, with the count). **Done** is the column with id `done`, else one
  named "Done"; with neither, `space`, `X` and Clear say so instead.
- **Archive view** ("Archive" in the header, or `A`): replaces the columns
  with a 640px list of archived and deleted tasks, newest first (title; when,
  from which column, agents, the notes' first line), through the filter.
  `j` `k` select, `r`/`enter` or "Restore" puts one back at the end of its
  column (the first column if that's gone), `esc` closes. Its agents' labels
  were never cleared, so live ones rejoin it.
- **Waiting time:** a live agent that isn't working shows how long it has
  waited, as plain words after its space (never a pill, so it isn't read as
  the cache badge): "· waiting 6m" (needs you, in the blocked color, or done
  and not looked at, `dim`). Idle agents show none: it comes from the
  terminal's `status_ms`, the last change of the agent's own status, and
  looking at a done agent (done → idle, an app-side "seen") doesn't move it,
  so "idle 3h" would mean "finished 3h ago". Inbox cards show it after the
  space name.
- **Space chips:** under the header (and Next up), a row: `s` hint, "All n",
  then one chip per space with something on the board (sidebar order): its
  tile, name, count of tasks and Inbox agents, and a blocked-color dot when
  an agent there waits for you. A click filters the board to that space (a
  task counts for its own space and each of its agents'), again clears;
  `s` / `S` step through the chips, `esc` clears. Shown with 2+ spaces.
  Chips and counts come from the unfiltered board and Inbox, so filtering
  never hides a chip.
- **Status outlines:** a live agent row (and an Inbox card) waiting on you
  is outlined: done (finished, not looked at yet) in the done color, needs
  you in the blocked color, idle (finished and seen) in a faint done color.
  Working agents get an outline in the working (spinner) color that slowly
  breathes between part and full strength (a full outline fading in and out
  over a part-colored border) (`loop("opacity")`, native). A line travelling round the
  border isn't possible: Herdr animates only opacity, size and position, and
  spins only SVGs.
- **A cache badge nearly out** (under a fifth of its time left: about 12
  minutes of a 1h cache, 1 of a 5m one) breathes the same way, a little faster.
- **Undo** ("↶ Undo" in the header, or `u`): puts back the board as it was
  before its last change, up to 50 steps (in memory: since the window opened).
  A change made outside the window (an agent's `corral` command, another
  window, an edit of the file) is a step like your own, so undo walks back
  through yours and theirs in order. When it takes back an agent's change, the
  bar says so: "Undid t4's change to Fix login". The board's own saves (agents
  rejoining, sessions and PR links recorded), here or in another copy, aren't
  steps: they are replayed onto the undo history so undo keeps them. From
  outside, those are recognized by what they do: rows added, rows changed, or a
  row's address swapped with its session kept. A row that left its task, for
  another or for the Inbox, is a person's change and so a step. Several
  outside changes seen in one reload are one step. If the file isn't what the
  step left, undo stops and says so (backups remain). Terminal labels follow
  the undo. **Redo** ("↷ Redo", `U` or `ctrl-r`) puts an undone step back,
  under the same rule; a new change, yours or an agent's, drops what's left to
  redo. After either, the board has the keyboard and a task the step moved (or
  brought back) is selected.
- **Notes stay whole.** If an agent adds to a task's notes while you have them
  open, saving keeps both: your text, then what was added. Cancel keeps the
  addition too.
- **A save that fails loses nothing you typed.** A note, a new task's title or
  a name that couldn't be saved is back in its box when you open it again (for
  a new task, the next one you add), until the board closes or reloads. Labels
  go back to what the board says.
- **Closing the popup** waits for the saves under way, 4s at most. One that
  failed meanwhile is told in a notification, as the bar goes with the popup.
  Esc and `cmd-shift-k` are Herdr's own way to close it and don't wait: a
  change made in the instant before can be lost, but no lock is left behind.
- **Links** (PRs and Jira issues): pull/merge request links each agent
  printed (GitHub, GitLab, Bitbucket Cloud and Server/Data Center) and Jira
  issue links (`…/browse/KEY-12`). Chips are labelled by repository ("web-app
  #412", "helm-charts !7") or issue key ("SHOP-123"), one per line under the
  agent's space. Unpicked, a row shows the newest link of each repository (or
  Jira project), newest first, at most three. While the row is picked
  (`enter` on the card; the agents' own number hints hide meanwhile, since
  digits now mean links), it lists all of them (up to nine), numbered: `1`–`9`
  opens one; under each chip, a dim line gives the host and how long ago it
  was last mentioned (its own line, so nothing is cut); a long repository name
  shortens with … (the tooltip has the link). And
  a link last mentioned an hour or more before the agent's latest link (in
  any repository) fades to 50% opacity (an earlier round, most likely; links mentioned
  close together, a dev and a prod PR say, stay lit, and links without a
  recorded time are never dimmed). By mouse: after the unpicked links a dim
  "+N more" chip (or "⋯" when none are hidden) picks the row, and "less"
  under the picked list unpicks it. In the picked list, a click on a group's
  name opens its repository (the PR link without its `/pull/N`,
  `/-/merge_requests/N` or `/pull-requests/N`) or Jira project
  (`/browse/KEY`). Mouse only, by choice: it's one click from any PR anyway. A click opens
  any chip. A chip is `accent` (text, and the tint behind at `1a`), or for a
  GitHub PR whose state is known, GitHub's color for it: open `#3fae6a`,
  merged `#8b7cf6`, closed `#f85149`, draft the theme's `muted` (the tooltip
  names the state). See PR states.
  The row keeps the last ten (`links: [{ u, at }]`, in the order
  they were last mentioned; older boards' bare URLs still read), and they
  stay after the agent ends. "Newest" is the last mentioned, so a PR the
  agent keeps talking about moves to the front. Only full links with a
  number count: a bare "#412" or `git push`'s "create a pull request" link
  doesn't. "Last mentioned": for Claude, the time of the transcript line
  that last had it (so a re-posted PR is fresh again, even in the same
  order); for other agents, when it was seen again after a link that had
  come after it (a screen has no times).
- **A card's own links** are put there on purpose, by you or by an agent
  (`corral link`); the ones above are only what an agent printed. They are chips
  of the same look, labelled as above ("web-app #412", "SHOP-123"), a GitHub PR
  in its state's color. Any other page is labelled by its host and last part
  ("wiki.example.com: Release plan", cut at 40 characters; only the host when
  that part is an id), an issue on GitHub or GitLab as "web-app #7". A click
  opens one; it neither opens nor drags the card. Only `http` and `https`. A PR
  or a Jira issue is kept without what follows its number (`/files`,
  `/overview`, `?…`, `#…`), and a GitHub link always as `https://github.com/…`,
  its owner and repository compared without case, so it is on a card once. A link can be on several
  cards. No status is stored.
  - **Keep one an agent mentioned:** pick the agent; "keep" after a link puts it
    on the card ("on card": a click takes it off again). By key: `p`, then its
    number.
  - **Take one off:** its "×", or `p` on the card, `x`, then its number. `p` and
    a number opens it. Both are undo steps.
- **Filter:** shows tasks whose title, notes, reason for waiting or agent names contain the text,
  and Inbox entries whose name does.
- **Keys** (only while the board has the keyboard; text fields take every key):

  | Key | Action |
  |---|---|
  | `h` `l` / ← → | previous / next column |
  | `j` `k` / ↓ ↑ | next / previous card |
  | `g` `G` | first / last card |
  | `H` `L` / shift-← → | move the card to the previous / next column; it stays selected, so repeat to carry it further. On an Inbox agent, `L` makes it a task in the first column (as dropping it there does) |
  | `K` `J` / shift-↑ ↓ | move the card up / down |
  | `m` | "Move to:", then 1–9 picks a column (an Inbox agent becomes a task there) |
  | `space` | move the card to Done (asks; `a` ticks "Don't ask again") |
  | `n` | new task in this column (a draft card at the top: Enter adds it there and selects it, Esc cancels; no card shows as selected meanwhile; under a space filter it gets that space) |
  | `c` | the column's menu (its letters pick, `esc` closes) |
  | `e` | rename the card (an Inbox entry: make it a task, which is then selected) |
  | `i` | edit the card's notes |
  | `w` | what the card waits for, and when to check again (in an open launch form: a new worktree) |
  | `a` | launch an agent from the card |
  | `enter` | pick one of the card's agents: `j` `k` move, `enter` goes to it or resumes it, `1`–`9` open its links, `p` then `1`–`9` keeps one on the card (again: takes it off), `a` opens the launch form, `d`/`x` take it off the task, anything else leaves (only `h` `l` carry on) |
  | `t` | on an Inbox agent: add it to an existing task. Move to the task with the usual keys; `enter` adds it, `esc` cancels (the bottom bar says so) |
  | `1`–`9` | go to (or resume) the card's Nth agent |
  | `p` | the card's own links by number: `1`–`9` opens one, `x` (or `d`) first takes it off instead |
  | `x` | archive the card |
  | `d` | delete the card (asks) |
  | `X` | archive everything in Done (asks) |
  | `u` | undo |
  | `U` / `ctrl-r` | redo |
  | `A` | the Archive view |
  | `s` / `S` | filter by space: next / previous chip (through All) |
  | `/` | filter (in the box, `esc` goes back to the board) |
  | `esc` | one thing at a time: closes the launch form, else clears the text filter, else the space filter |
  | `?` | key help (again: closes) |

- **Selection.** The selection is always a card or column that exists (cards
  go when archived, filtered or an agent ends; it moves to their neighbour).
  A click selects what it lands on: a card (its buttons too), a column's
  header or empty space, the column of a "+". A dropped card, the task an
  agent was dropped onto, a new task and an undone move are selected. The
  launch form closes when the selection leaves its card.
- **Opening the board.** In the corral layout: the Board button in the top bar, or
  `cmd-shift-k`, flips the work area between terminals and board; the board
  takes the keyboard when it shows, the terminal pane gets it back when it
  hides. Elsewhere: `cmd-shift-k` opens the board as a window (90%×85%) and
  closes it again.
- **The agent you were on.** Each time the board shows (flipped to, or
  opened as a window), if the pane focused before ran an agent the board
  shows, its card is selected (its task, or its Inbox entry) and scrolled
  into view, as after a key. Just the card: no row is marked. An agent on an
  archived task, hidden by a filter or not on the board, or a pane that runs
  no agent leave the selection as it was; so does any edit in progress (an
  open launch form, a text box being typed in, a rename or notes box, a
  new-task draft), so a typed first message is never lost. Once per show:
  clicks and keys after it win. The pane is named by `focused()`'s `agent`,
  `shown` and `terminal` (any that is set; matched against the board's
  addresses). In the layout, `flip` reads them before the flip and passes
  them as shared `"corral.from"` (`{ at, ids, space, tab }`, used within 5s,
  once per `at`, and only by a board whose `focused()` space and tab match:
  the API has no window id, and `shared` is app-wide and persisted); the
  window reads them at its first render (the window isn't a pane, so that is
  still the pane under it) and applies them once the board file has loaded.
- **Live.** The board redraws on Herdr's data changes, reloads when
  `board.json` changes on disk, re-reads a Claude transcript when it changes,
  and checks everything every 30s (the countdown, session ids, rejoining
  agents). Nothing animates on a timer; the only short loop is autoscroll's, and only during a drag. With several copies open (a popup
  over the layout's board, boards in two windows), one keeps the records
  (rejoining agents, session ids, links), claimed through
  `shared("corral.keeper")` and taken over after 75s of silence, so two
  copies don't do the same work twice.
- **The `corral` command** (`corral-board/bin/corral`) is the board for agents
  and scripts. `corral --skill` is its manual, `--json` works everywhere, and
  every change names the terminal it came from.

  | Command | What it does |
  |---|---|
  | `corral ls [--column C] [--link TEXT] [--stale DAYS] [--activity] [--talk]`, `show <task> [--talk]`, `me`, `columns` | read; `me` is the task of the terminal it runs in. `--link` finds a card by an issue key, a URL or a PR (`web-app#12`), whole names only |
  | `corral ls --due` | cards whose date has come, oldest first (goes with the other options) |
  | `corral ls --archive` | archived and deleted tasks |
  | `corral inbox` | running agents on no task, as the Inbox shows them |
  | `corral changes [--as NAME] [--peek]` | what is different since this reader last asked |
  | `corral log [task] [--since 2d] [--limit N]` | who changed what, newest first |
  | `corral add "Title" [--column C] [--note TEXT] [--link URL]… [--space S]` | a new task, last in the column (default: the first column) |
  | `corral note <task> TEXT` | adds to the notes on a new line; `-` reads stdin |
  | `corral move <task> <column> [--for "REASON"] [--until DATE]` | to the end of that column; the two options only into Waiting |
  | `corral wait <task> ["REASON"] [--until DATE] [--clear]` | what it waits for and when to check again; a part not given stays, `--until none` takes the date off. It doesn't move the card, and says so when that isn't in Waiting |
  | `corral link <task> <url>…`, `corral unlink <task> <url>` | the card's own links |
  | `corral rename <task> "Title"`, `corral archive <task>`, `corral restore <task>` | as on the board. Archiving is refused while an agent works on the task, unless `--force` |
  | `corral start <task> [MESSAGE] [--agent CMD] [--space S] [--cwd DIR] [--bare]` | starts an agent for the task, as Launch does, in a tab at the end of the space; you stay where you are |
  | `corral resume <task> [terminal]` | an ended agent again, as Resume does, without going to it. Refused while it runs, when several could be meant, and when Claude's conversation is no longer on disk |
  | `corral attach <task> <terminal>` | puts a running agent on a task; it leaves its old one |

  A task is named by id, `me`, or its title (any case; a part, if only one
  matches), a column by id or name. It never deletes a task or replaces notes. It
  refuses to write a board with a newer schema or broken JSON, one past 1 MiB,
  and while the board is in demo mode.
  - In its JSON a task has `wait` (`{ for, since, until }` or null) and `due`.
  - In its JSON a task's `links` are the card's own; the ones an agent printed
    are that agent's `mentioned`.
  - `start` with a message adds a block after it: the card's title, id and links,
    `corral me`, `corral --skill`, and to run `corral link` for a pull request or
    a ticket it makes. Not with `--bare`, nor on another machine, nor after a
    slash command (it would become its arguments).
  - `--activity`: when the person or the agent last said something in a Claude
    conversation on this computer; `--talk`: also the last message to
    the agent and the last from it, marked as quoted data. The one to it may be
    another agent's; one that `corral start` sent is marked. What corral or the
    launch form added to it is left out. Read from the transcript's end; tool calls, summaries,
    sub-agents, bare slash commands and notifications don't count, and the file's own time is
    never used (a resume changes it). `--stale` goes by the later of that and
    `updated`. A conversation that is gone is said to be missing.
  - `changes` compares the board with the snapshot it kept for this reader: the
    caller's task, else its terminal (with the time it was made, as addresses are
    used again), or the `--as` name. Tasks, columns, notes, links, agents and
    their states, what a card waits for; not sessions, folders, mentioned links or
    the order in a column.
    The first time there is nothing to compare with. `--peek` doesn't count as
    having asked.

## Built from

- **Folder** `mods/corral-board/` once installed (in this repo:
  `corral-board/mods/corral-board/`): `main.js` (the view), `store.js` (load,
  migrate, save, backups), `cache.js` (Claude cache), `codex.js` (Codex sessions), `gh.js` (PR states), `wait.js` (what a card waits for, dates), `mod.json` `{ "place":
  "none", "title": "Corral Board", "focusable": true, "overlay": { "kind":
  "window", "width": 0.9, "height": 0.85 } }`, `jsconfig.json` (`checkJs`).
  Plain JavaScript, no npm packages, no bundler.
- **`bin/corral`** (next to `mods/`): one Python 3.9+ file, standard library
  only, linked into a folder on the PATH. Its version is the board's `BUILD`,
  read from `main.js`.
- **Props:** none → the board; `{ role: "pill" }` → the corral layout's
  Board button in the top bar ("Board", or "Terminals" while the board
  shows; a blocked-color badge counting agents that need you or are done
  and unseen, sub-agents left out), which also receives `corral-board.toggle`: it is always
  on screen, and Herdr delivers a mod's commands only to copies on screen.
- **State:** `~/.config/herdr-app/corral/board.json`, read with
  `readTextFile`, written under the lock with `writeTextFile(path, text,
  expected)` (refused when stale: reload, re-apply, retry up to 3 times),
  watched with `watchFolder`. Before each save the replaced version goes to
  `corral/backups/board-<UTC time>.json`. Kept: the newest 50, and the first
  of each of the last 30 days (UTC) that have one, which is the board as the
  days before left it (an agent's triage can use up 50 in minutes). Not inside
  the mod folder: a write there would reload the mod.

  ```json
  { "schema": 1,
    "columns": [ { "id": "todo", "name": "To do" } ],
    "tasks": [ {
      "id": "t-mvzb7etqk4u0", "title": "Fix login", "notes": "", "column": "todo",
      "space": "spfa98…", "created": 1793614046059, "updated": 1793614046059,
      "agents": [ { "address": "t7", "app": "claude-code", "name": "Fix login",
                    "space": "spfa98…", "started": 1793614046059,
                    "session": "531369f2-…", "cwd": "/Users/me/dev/app" } ],
      "links": [ "https://github.com/o/web-app/pull/12" ],
      "wait": { "for": "Ana: re-review PR 12", "since": 1793614046059,
                "until": "2027-01-05" },
      "by": { "who": "Claude Code", "address": "t4", "at": 1793614046059,
              "what": "moved from To do" } } ],
    "archive": [],
    "prefs": { "confirmDone": true, "customCommand": "pi --model x" } }
  ```

  Order within a column is order in `tasks`. Ids are never reused. `session`
  and `cwd` are set only for Claude agents whose conversation is on disk. On
  load, a lower `schema` runs each migration in turn; a higher one shows the
  board read-only with a banner and never writes. `links` (the card's own) is left out when there are none. What
  isn't a web link in there, or isn't a task in `archive`, is left alone and stays.
  `wait` is left out when there is none; `for` may be "" (a date alone), `until`
  null. `since` is when this reason was set: a new date keeps it. A value that
  can't be read counts as none and stays in the file. `updated` doesn't change
  with it.
  `resuming` (`<ms epoch>:<random>`) is on an agent's row while it is resumed: written
  under the lock before the new terminal is asked for, gone with the new address or a
  failure, void after 90s. It is bookkeeping: no undo step, no log line. `by` is set by each `corral`
  write (`who` is the terminal's name or its agent's, "corral" when unknown)
  and dropped when you move the card.
- **Lock:** `corral/board.lock`, taken by the board and by `corral` around each
  save (read, change, compare, write), never while waiting for a program or a
  person; the backup is made after it is let go. It is a symlink whose target
  is its owner's token, `<random>:<ms epoch>:<who>`: making a symlink is atomic
  and carries its content. The board makes it with `ln -s`, `corral` with
  `os.symlink`. Taken already: try again every few tens of ms for 3s, then give
  up with nothing written. Saves of one window queued behind one that gave up
  get a single try each, so a busy board fails them all in about 3s. Just
  before writing, and before releasing, check that it still holds your token.
  Older than 15s, its holder is dead. To remove it, take a guard,
  `board.lock.takeover` (a symlink of the same kind), read the lock again, and
  delete it only if it is still the one judged dead; then let the guard go and
  take the lock the usual way. A dead guard is removed in the same way, under a
  guard named after its token. The compare before the write stays, for older
  boards and editors that don't lock. Where `ln` doesn't work at all, the board
  saves without the lock. The board runs its own saves and reloads one after
  another.
- **Log:** `corral/log.jsonl`, one JSON line per change, added by the board and by
  `corral` after a save: `{ at, by, what, task, title, from, to, url, agent, name }`,
  the last ones where they apply. `by` is `"person"` or `{ who, address }`. An undo
  or redo has the changes it made and `undid` or `redid`: whose change that was
  (`null`: not known). It says that notes changed, never what they say; the same for what a card waits
  for (`wait_set`, `wait_changed`, `wait_cleared`), whose date it does have. A save that
  changes several things has a line for each; one that changes nothing it follows
  ("Don't ask again", say) has none. Not in it: the board's own bookkeeping, edits of the
  file by hand, changes by boards from before the log, and one cut off right after
  its save (the window closed, a crash). Lines that can't be read are skipped.
  - Both compare the board before and after (`snapshot`, `differences`; the same in
    `store.js` and `bin/corral`, as are the dates and wording of `wait.js`; what
    `corral changes` uses). An agent just started counts as new even when the 30s check added its row first.
  - Lines written at the same moment don't mix: each write is one `write` of at most
    4000 bytes to a file opened for appending. `corral` does that itself, the board
    with `sh -c 'cat >> "$2" <<EOF…'` and the text as an argument, never as shell
    text. The board writes after the lock is let go.
  - Past 512 KiB the next save renames it to `log.1.jsonl` (replacing that one),
    under the lock; a line being added then ends up in the renamed file. So both
    together stay near 1 MiB. A log that can't be written fails nothing.
- **Readers:** `corral/readers/<name>-<hash>.json`, what each reader of `corral
  changes` last saw. Not used for 90 days: dropped.
- **Binding:** the task lists the agent's address, and the terminal carries
  `corral.task=<task id>` (`hc label <t> corral.task=<id>`; `corral.task=`
  removes it). Every 30s, live terminals that carry the label and run an agent
  (`report.app`) rejoin their task if it lost them. A listed address counts as
  that agent only while its terminal still carries the task's label and runs
  an agent; otherwise the row is "ended". A live agent on a row whose terminal
  lost the label (a failed `hc label`) gets it back at the same check, unless
  the terminal is younger than the row (another one with an old address).
- **Session ids:** a row gets its agent's conversation (`session`, `cwd`)
  the moment the agent joins a task, when the board knows it already (an
  Inbox agent made into a task or dropped on one), and at every 30s check
  otherwise (a fresh launch has none until its first message). A live agent
  in no task whose conversation is an ended row's (resumed by hand with
  `claude --resume <id>`) goes back on that row: labelled, the row's address
  moved to it, as Resume does.
- **Launch / resume:** `exec("herdr-app", ["do", "tab.new", JSON.stringify({
  space, name, argv, task?, folder? })])` → `{ space, tab, terminal }`, then
  the label, then `pane.focus {terminal}`. Custom commands are split on
  spaces, quotes kept together; no shell syntax.
- **Cache** (`cache.js`, Claude only, this machine and other machines whose
  `machines()` layout is `ready`; entries keyed by machine and pid):
  `terminals()[i].foreground.pid` → `~/.claude/sessions/<pid>.json` (`sessionId`, `cwd`,
  `status`, `waitingFor`) → `exec("find", …)` once for
  `~/.claude/projects/*/<sessionId>.jsonl` → `exec("tail", ["-c", "2000000",
  path])`. TTL = 1h if the last `api-request` line with a `querySource` of
  `"repl_main_thread"` or `"repl_main_thread:…"` (an output style adds
  `:outputStyle:custom`) has a `cacheControl[].value.ttl` of `"1h"`, else 5m (the
  last known one if none is in the tail). Expiry = last `assistant`
  `timestamp` + TTL. `watchFolder` on each transcript's folder re-reads it.
  On another machine (`m/t4`): its home from `exec("printenv", ["HOME"],
  {on})`, the session file by `readTextFile(path, {on})`, `find` with `{on}`,
  and no watcher (local only): every 30s tick runs one `sh -c` there that
  exits 3 when the transcript's size is unchanged, else prints the size and
  the tail's `assistant`/`api-request` lines.
- **PR states** (`gh.js`): every copy of the board, on its 30s tick, asks
  `gh api graphql` (this computer's `gh` and login, tried as `gh`, then
  `/opt/homebrew/bin/gh`, `/usr/local/bin/gh`) about the github.com PRs on
  the board's tasks, one query with a `resource(url:)` alias per PR (at most
  50, newest first), each PR again after 5 minutes. A PR the login can't see
  comes back null and stays unknown. In memory only. No `gh`: never asked
  again until the board reloads. GitLab, Bitbucket and GitHub Enterprise links
  get no state.
- **Codex sessions** (`codex.js`, for resume; no cache badge): Codex records no process → session link (its TUI writes through a shared `codex
  app-server` daemon and logs without a thread id), so it is matched: every
  30s, one `bash -c` per machine with live Codex agents prints each process's
  `ps -o etime=` and the first line (`session_meta`: `id`, `timestamp`, `cwd`,
  `thread_source`) of every `~/.codex/sessions/**/rollout-*.jsonl` changed
  since the oldest started. Each agent takes the newest unclaimed user
  session in its folder started at most 10s before its process, newest
  process first; none: the id after `codex resume` in its argv. One that
  already has a session keeps it, unless it is the only Codex agent in its
  folder (then `/new` moves it along): with two, a new session can't be told
  apart, and keeping the old conversation beats swapping theirs.
- **Space tiles:** the first letter of the space's name on the color the
  shipped `spaces` mod assigned (shared `"space.colors"`: id → `ansiN`), from
  a copy of its table: `ansi6 #22a99a`, `ansi3 #e3814f`, `ansi4 #5b8def`,
  `ansi5 #8b7cf6`, `ansi2 #3fae6a`, `ansi1 #d9649a` (default `ansi6`). Shown on
  cards, the space filter, and in the launch form's Space picker (its choice
  and each option).
- **Herdr data:** `agents()`, `terminals()`, `spaces()`, `machines()`,
  `knownAgents()`, `theme()`, `layout()`, `focused()`, `shared()`.
  **Commands:** `layout.select`, `pane.focus`. **Programs:** `herdr-app`,
  `hc`, `find`, `tail`, `ls`, `rm`, `mkdir`, `ln`, `readlink`, `sh`. No network.

## Demo mode

For screenshots (`preview.png`) without your own tasks. With
`<appHome>/corral/demo.json` present when the board starts, it shows that
file instead: `{ board, spaces: [{ id, name, color }], agents: [{ address,
task?, title, app, space, status, cache?: { min, ttl } }] }`. Agents with a
`task` sit in it as live rows, the others in the Inbox; cache badges count
down from `min`. A task's `wait` is `{ for, days, in }` there: waiting for `days`,
to check `in` days from now (0: due), so it never goes stale. Program icons are borrowed from a running agent of the
same app. Nothing is saved, labelled or polled, and the real `board.json`
isn't read. `scripts/demo-board.json` (at the repo root) is the one used for the preview: copy
it to `corral/demo.json`, reload the mod, screenshot, delete the file,
reload again.

## Watch out

- **A Claude `/resume` of a conversation from another folder runs in Claude's
  background daemon** (Claude Code 2.1.x: a `claude bg-spare` process),
  not in the tab: the tab's `claude` only shows it and holds an empty
  session of its own. Herdr then reports the tab as a shell, so the board
  can't see that agent at all. Resume from the board, or
  `cd <folder> && claude --resume <id>`.
- **Claude's `querySource` grows suffixes:** with an output style it is
  `repl_main_thread:outputStyle:custom`. An exact match missed those, read
  every 1h cache as 5m and showed "cold" with most of the hour left.
- **Session ids saved only at the 30s check** lose an agent that ends
  sooner: made into a task from the Inbox and quit seconds later, it had no
  Resume. Save them when the agent joins.
- **A text box finishes only itself.** Opening a second box fires the first
  one's blur after the second has replaced `this.rename` / `this.notesEdit`:
  a blur handler that read those saved the wrong box and closed the new one.
  Bind each handler to its own editor object, and after a box was just given
  the keyboard (`focusBox`), don't take it back for the board.
- **Two boxes that belong together:** going from one to the other is a blur too,
  and mustn't save. Which box has the keyboard now is known only a moment later,
  so the blur looks again after 30ms, counted as a save under way (or a closing
  popup would lose the text).
- **Asking on a card that is still being moved:** opened only once the move was
  saved, the box would miss the first letters, and those are board keys. It opens
  at once, on a card that may not be there yet, and closes (its text kept) if the
  move fails.
- **A new box doesn't scroll to its cursor.** A rename box opened on a long
  name had the cursor at the end but showed the start: a text box scrolls to
  its cursor only when the cursor moves after the box is drawn. Opening a
  box with text (rename, the notes editor), `toEnd` puts the cursor at the
  end, then 50ms later moves it to the start and back.
- **The drop line takes no room.** A line inserted between cards pushed the
  card under the mouse down, out from under it, which moved the line, which
  moved the card back: it flickered. It is drawn absolute over the gap, and
  the gaps keep the last drop spot. A pointer coming into a gap from another
  column has none: it gets that gap, not the column's end.
- **A bad read must not end in a write.** A parse error sets read-only; a
  good read clears it, and a save whose retry reloads into read-only stops
  (else it wrote the old board over a half-saved hand edit).
- **A reload during your own save looks like someone else's change.** The folder
  watch fires between the write and the board noting what it wrote; the save
  then became an outside undo step too. Saves and reloads go through one queue.
- **Replay bookkeeping row by row.** Copying a task's whole agents list onto
  older versions put an agent into the version from before its launch, so
  undoing the launch left it there.
- **"Try again" after a failed launch starts a second agent.** The tab exists
  before the row is saved. The message says the agent runs; its label brings it
  onto the card.
- **Set a label, then fail to save, and the 30s rejoin applies half the
  change.** After the last queued change that touches an agent, its label is set
  from the board as it then stands. Not after each: a failed one would undo the
  label of a later one still to be saved. Herdr's data shows a new label late,
  so the rejoin goes by the one just set, and looks again inside its save.
- **Closing a popup cancels its tasks,** a half-done save included. `close(cx)`
  gets 250ms, too little to finish one: it only lets the lock go, with one
  program that runs on by itself.
- **Moving a dead lock aside to look at it is a race.** A live one can be moved
  by mistake, and its owner then can't release it, or a third one gets in.
  Hence the guard, and looking again under it.
- **A shell's `printf >> log` may split a text over two writes,** and another
  program's line lands between them. `cat` passes on what it read in one, so the
  log goes through a here-document, a small piece at a time.
- **A transcript's last line can be from a tool, a summary or a sub-agent,** and
  its file time from a mere resume. Look for the last real message, from the end:
  the files grow to many MB.
- **An event's `cx` is stale once its handler returned,** so also after its first
  `await`. Anything that waits runs in `cx.spawn` with that task's own `cx`; a
  test fires every handler with one that ends.
- **`herdr-app check` runs `init` for real and quits at once,** which could
  leave the lock behind: the board doesn't save while `checking()`.
- **`tab.new` without `folder` uses the folder of the terminal the person has
  focused.** `corral start` always passes one: `--cwd`, else the space's first
  terminal's folder, else where the space was made.

- **Take the keyboard once per request, never per render.** As a popup
  (`mod.open:corral-board`) nothing sets `corral.focusAt`; a check that
  stayed true on every render refocused the board each time and pulled the
  keyboard out of a new task's text box, which then closed empty (issue #1).
- `node --check main.js` passed a file missing a `)` that Herdr's parser
  rejected ("Unexpected token ';'", at a column past the line's end). Run
  `herdr-app check` (dev-sync does) and trust it, not node.
- PR links: Claude's come from its transcript tail (so also links it only
  read, e.g. a `gh pr list`); other agents' from their screen at each 30s
  tick (`hc read --json`; Claude's screen has no scrollback): a link that
  scrolls away between ticks, or wraps across lines, is missed.
- A first message that's filled in but not sent isn't possible: `hc send`
  and `tab.new {task}` always press Enter, `hc keys` presses named keys only,
  `terminal.paste` uses the clipboard, and `claude`/`codex` take a prompt
  only to send it.

- **Hot reload doesn't follow a symlinked mod folder.** Copy the folder into
  `mods/` (this repo: `scripts/dev-sync.sh`), and bump `BUILD` in `main.js` on
  every change: the header shows which build is running.
- **`herdr-app check` and `herdr-app status` miss render errors** in parts
  the first render doesn't reach (agent rows, cards). The window shows "This
  view could not be re-rendered" instead. Look at the running board
  (`herdr-app shot`) after each change.
- **Tasks spawned from `render` never run**, silently. Focus can't move from
  `render` either. The board starts one long-lived task in `init` and wakes
  it from `render` to take the keyboard.
- **A hidden stack child doesn't render.** A request made while it's hidden
  (the flip's focus request) must be repeated after it shows: the Board button
  asks again 120ms after flipping.
- **`pane.focus` then `focused()`:** `focused()` hasn't caught up yet; refocusing
  "the focused pane" right after a `pane.focus` undoes it.
- **A text box that disappears while it has the keyboard sends no `blur`**
  (its card closed, the branch field hidden, an undo). Counting focus/blur
  events got stuck "typing" and swallowed every board key. The board now keeps
  the set of focused boxes, drops it whenever its own handle `is_focused()`,
  and hands the keyboard back when a focused box is no longer drawn.
- **Herdr's Tab moves focus through the whole window** (the filter box, then
  out of the board, where its keys no longer arrive) before the board's own
  key handler can stop it, and `tab_stop(false)` is not wired on `Input`
  (check warns). So the board doesn't use Tab; `i` and `esc` move in and out
  of the message box.
- **A native scroll area can't be set to an offset.** A `ScrollHandle`
  (installed `gpui-kit.d.ts`) reveals a child (`scroll_to_item`) and reads
  `offset()` and `content_size()`, but can't scroll to a given offset, and
  autoscroll moves a column a few px a frame. Each column body is `overflow_hidden` with its
  content placed `absolute` at `top(-scrollY)`; `on_size_change` on the body,
  the content and every card gives the heights, the wheel moves the offset
  (shift + wheel is left to the board; a mostly vertical swipe that moved the
  column stops there, as the native area did), and a column whose content
  shrank is clamped back.
- **Event positions and measured sizes are window px.** Mouse positions,
  `bounds`, `on_size_change` sizes (and wheel deltas, taken the same way)
  are scaled by the zoom; what the board writes (`COL_W`, its offsets) is
  not. At zoom 0.9 the mix put the pointer in the column to its left, left
  columns short of their end, let the board scroll past its last column, and
  had the ghost lag the pointer. Divide by `settings().zoom`, read live,
  before mixing (`zoom()`, `inView()`).
- **Content moving under a still pointer sends no mouse event.** During
  autoscroll nothing reports what is now under the pointer, so `over` was
  left on a card scrolled away. Each step works it out from the layout
  instead (`overAt`: column from the area's box and `scrollX`, card from the
  measured heights and `scrollY`, the same halves and middle band the cards'
  own handlers use); a card not measured yet keeps the old target. A wheel
  scroll during a drag does the same.
- **Leaving the board used to end a drag** (the root's `on_hover(false)`
  cleared it), so a card pulled past the right edge snapped back. No handler
  hears a release outside the board (there is no `on_mouse_up_out`), so the
  drag is kept (`outside` holds the edge it left by) and the first move back
  decides: `pressed_button === "left"` on that move carries on, anything
  else ends it (`endDrag`). Every move handler that can see the pointer
  first (card, column body, columns area, board) checks it. A board hidden
  mid-drag stops its autoscroll; the drag ends at the first move after it
  shows again, the button no longer held.
- **Mouse moves are no longer stopped at the card.** `track` used to stop
  propagation, so the columns area never saw moves over cards and couldn't
  note its box or start autoscroll. Now every move reaches the area and the
  board; `track` sets `moveTracked`, so the column body (a card set the target
  first) and the board (which clears the target off the columns) leave it.
- **A reload can show "This view could not be re-rendered … interrupted"**
  for one frame after `dev-sync`; a second `herdr-app shot` showed the new
  build. Look twice before hunting a bug.
- **Columns stretch** (`items_stretch` on the row) rather than `h_full()`,
  which sized them to the row's full height plus its padding and left a
  little scroll at every column's end.
- **`cx.bind_keys` bindings are app-wide and outlive the mod** (until Herdr
  restarts); a removed one fails as an unknown command. Don't use them.
- **A textarea's `submit` fires on every Enter**, with `shift` / `secondary`
  flags; on Shift+Enter it also inserts the line break itself. `cmd-enter` is
  taken by the textarea on macOS.
- **Theme colors may carry alpha** (`#ffffff18`): cut to `#rrggbb` before
  adding one. `flex_shrink` needs its number.
- **Element events:** a press on a text field must stop propagation, or the
  board's own press handler takes the keyboard back. A drag's release also
  fires `on_click` on what's under it.
- **The textarea's cursor** starts at 0; `set_selected_range` after `focus()`
  puts it at the end.
- `tab.new` runs the agent in your shell, which stays when the agent exits:
  "ended" means no agent runs there, not that the terminal finished. Claude
  writes `sessions/<pid>.json` at start but the transcript only with the first
  message; `claude --resume` refuses a session without one.
- An unavailable machine makes its agents "away", never "ended".
- The space tile colors are a copy of the `spaces` mod's table; a Herdr that
  changes them needs the copy updated.
- The cache color is relative to each cache's own lifetime; read the minutes
  to compare agents. Codex and OpenCode agents get no cache badge. Remote
  badges lag up to 30s behind a reply (polled, not watched).
- Remote Claude cache and resume were built without a Claude agent ever
  running on another machine (2026-11-03: only Codex on `martinkozle`).
  The pid part holds: `hc get m/t1` gives that machine's own pid as
  `foreground.pid` (checked with `ps` there), and mods' `terminals()` carry it
  for remote terminals (Codex resume on `martinkozle` relies on it and works).
  `hc ls --json` leaves `foreground` out for every terminal.
- The Codex session match is a guess from folder and start time: two Codex
  agents started in one folder within ~10s can swap sessions, and after
  `/new` in one of two agents sharing a folder, it keeps its old
  conversation. No hook can do better: Codex runs hooks in its shared
  `codex app-server` daemon (hook input: session id, transcript path, cwd),
  not in the terminal's process, and remote hooks don't get
  `HC_TERMINAL_ID` (tried in 0.1.10-dev, removed).
- `board.json` must stay under 1 MiB (`readTextFile`); the archive is what
  grows.

## Done when

- `herdr-app check mods/corral-board` passes and the header shows the build.
- A new board shows Inbox plus the five default columns; running agents are
  in the Inbox.
- Column "+" shows a draft card: Enter adds the task at the top, selected, Esc
  adds nothing; the task survives a Herdr restart.
- Typing in one card's notes and then clicking another card's notes keeps
  the first text; the second box stays open.
- Dragging an Inbox agent slowly down a column moves the drop line card gap
  by card gap, without flicker.
- A task dragged to the fourth spot of another column lands there; dragging an
  Inbox entry onto a task adds the agent (`hc get <t>` shows `corral.task`);
  dragging an agent row back to the Inbox removes it and its label.
- Launch opens a named tab in the chosen space with the agent running, its row
  on the card, and Herdr showing it.
- A Claude agent's badge matches its transcript's last reply + TTL, and turns
  "cold" after; once it exits, its row offers "↻ resume", which reopens the
  conversation.
- In the corral layout `cmd-shift-k` flips to the board and `j` works at once;
  flipping back lets you type in the terminal at once.
- Enter saves notes; Shift+Enter adds one line break; Esc on changed notes
  asks first.
- Deleting a non-empty column is refused; Clear empties Done into `archive`.
- Every save adds a file to `corral/backups/`; the newest 50 stay, and the
  first of each of the last 30 days that have one.
- `corral move <task> done` in a terminal moves the card at once, the card says
  who did it, and one `u` puts it back.
- A card dropped on Waiting asks what for; "Ana: logo" and `today` show on it in
  the blocked color, in Check now and in `corral ls --due`; moved to Done, all
  of it is gone, and `u` brings it back.
- With `ln -s "x:$(date +%s)000:me" corral/board.lock`, a move on the board
  doesn't happen and the bottom bar says the board was busy; 15s later it works.
- `python3 -m unittest discover tests` passes.
- Editing `board.json` by hand shows on the board without a restart; a
  `schema: 99` board opens read-only and is never written.
- `corral link <task> <PR URL>/overview` shows a chip under the title at once, the
  same URL again adds none, a click on the chip opens it without moving the
  card, its "×" takes it off, and `u` brings it back.
- With `corral` installed the launch form's first message is filled in, the
  cursor on the line after it; Enter sends it, and a cleared box sends nothing.
- `corral log` shows a card you dragged as "the person", an agent's
  `corral move` under its name, and your undo of that as undoing its change.
- `corral changes` twice in a row says "Nothing changed" the second time.
