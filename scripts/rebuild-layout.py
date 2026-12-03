#!/usr/bin/env python3
"""Rebuilds layouts/corral.json from Herdr's current main layout.

corral = Herdr's main + two edits (see RECIPE.md):
  1. the top bar's "tabs" block becomes a row "top": tabs + the Board button;
  2. the "main" tab block becomes the stack "corral-view": main + the board.

Run it after a Herdr update (Herdr rewrites layouts/main.json on every start),
then `git diff layouts/corral.json`, `scripts/dev-sync.sh` and look at it.
If an assert fails, main changed shape: fix the edit here, keep the recipe in step.

  scripts/rebuild-layout.py [path/to/main.json]
"""
import json, os, subprocess, sys

home = os.environ.get("HERDR_APP_HOME", os.path.expanduser("~/.config/herdr-app"))
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(home, "layouts", "main.json")
dst = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "layouts", "corral.json")
version = subprocess.run(["herdr-app", "--version"], capture_output=True, text=True).stdout.split()[-1]

main = json.load(open(src))

def find(node, id, parent=None):
    if node.get("id") == id:
        return node, parent
    for c in node.get("children", []):
        r = find(c, id, node)
        if r:
            return r
    return None

# 1. Top bar: the tabs block becomes a row "top" of tabs + the Board button.
found = find(main, "tabs")
assert found, 'no block "tabs" in main'
tabs, work = found
assert "px" in tabs.get("size", {}), f'"tabs" is no longer a fixed-height block: {tabs.get("size")}'
height = tabs.pop("size")
tabs_new = {"id": "tabs", "type": "block", "size": {"weight": 1},
            **{k: v for k, v in tabs.items() if k not in ("id", "type")}}
top = {"id": "top", "type": "row", "resizable": False, "size": height, "children": [
    tabs_new,
    {"id": "corral-toggle", "type": "block", "size": {"px": 124}, "window_drag": True,
     "content": {"mod": "corral-board", "props": {"role": "pill"}}},
]}
work["children"][work["children"].index(tabs)] = top

# 2. Work area: the main tab block becomes a stack of itself and the board.
found = find(main, "main")
assert found, 'no block "main" in main'
blk, sheet = found
assert blk.get("content", {}).get("tab") == "active", '"main" no longer shows the active tab'
stack = {"id": "corral-view", "type": "stack", "active": "main", "children": [
    blk,
    {"id": "board", "type": "block", "content": {"mod": "corral-board"}},
]}
sheet["children"][sheet["children"].index(blk)] = stack

out = {"id": "root", "cloned_from": {"name": "main", "version": version}}
out.update({k: v for k, v in main.items() if k != "id"})
with open(dst, "w") as f:
    json.dump(out, f, indent=2)
    f.write("\n")
print(f"wrote {os.path.normpath(dst)} from {src} (herdr-app {version})")
