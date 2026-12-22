# Working on herdr-corral

A Herdr app layout (`layouts/corral.json`) plus the Corral Board mod
(`corral-board/`, code in `corral-board/mods/corral-board`). Read
`corral-board/RECIPE.md` before changing the
board: it is the spec, and its Watch out section lists every trap found so far.
A local `STATE.md` (git-ignored, never commit it) may hold the maintainer's
current status and notes; read it too if it exists.

## Dev loop

- Edit in this repo, then run `scripts/dev-sync.sh`: it copies the mods into
  `~/.config/herdr-app/mods` (hot reload doesn't follow a symlink) and runs
  `herdr-app check` on each. It also refreshes a copy of the `corral` command in
  `~/.local/bin` if there is one. Trust that check, not `node --check`; a render
  error only shows in the window.
- Run `python3 -m unittest discover tests` after a change to `store.js`,
  `corral-board/bin/corral` or how the board saves. It uses a temporary app
  home and stub `hc` and `herdr-app`; the parts that run the board's own code
  need node. The tests run several at a time, each in its own folder; one that
  patches this process (`mock`, the environment) is marked `@alone`. The lock,
  the file format, the backups, the log and the comparison behind it exist
  twice, in `store.js` and in `bin/corral`, as do a link's tidy form and label
  (`cache.js`) and a card's wait, its dates and wording (`wait.js`): change both.
- Look at the result with `herdr-app shot`. Don't press keys or move the
  mouse in someone's open window: ask them to try interactions, and say
  plainly what you couldn't verify.
- The board runs two ways; check a change that touches focus or keys in both:
  in the `corral` layout (flipped with `cmd-shift-k`) and as a popup
  (`herdr-app do mod.open --name corral-board`).
- After a Herdr update: `scripts/rebuild-layout.py` rebuilds
  `layouts/corral.json` from Herdr's new `main` (see the layout recipe's
  Watch out), then sync and look.
- Demo data instead of the real board: `<appHome>/corral/demo.json` (see
  the recipe's Demo mode; `scripts/demo-board.json` is the one behind
  `preview.png`).

## Versions

- One version, `0.1.N`, shown in the board's header (`BUILD` in
  `corral-board/mods/corral-board/main.js`) and stated in `README.md` (Status) and the
  recipe (build).
- Bump `BUILD` on every change you sync, so the header shows which build is
  running: between releases as `0.1.N-dev.M`.
- Only the commit that gets pushed carries the plain `0.1.N`, with README and
  recipe matching. One pushed commit, one version; its message starts with
  "Corral Board 0.1.N: " and says what changed.

## Releasing

- `main` is what people install: herdr.dev lists the repo by its topics
  (`herdr-mod`, `herdr-layout`) and the layout recipe's first paragraph, and
  copies whatever is on `main`. There are no tags or GitHub Releases.
- herdr.dev's gallery shows one card per package: the repo root or a folder
  with its own `RECIPE.md`. A package with `layouts/` is a layout card; a mod
  inside a layout package gets no card of its own. So the root is the layout
  and every mod lives in its own top-level folder (`<name>/RECIPE.md`,
  `<name>/preview.png`, `<name>/mods/<name>/`). The layout recipe points at
  those folders; there is one copy of each mod.
- A fix for a GitHub issue goes through a PR with `Fixes #N`, credited to the
  reporter. Merge it by fast-forwarding `main` locally and pushing (GitHub
  marks the PR merged and closes the issue), so the signed commit is what
  lands. Other changes push to `main`.
- Commit and push only when the maintainer says so. Before pushing, check the
  author email and signature (`git log --format='%h %ae %G?'`).
- Keep the recipe in step with the code in the same commit; a new trap goes
  into its Watch out section.
