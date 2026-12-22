#!/bin/sh
# Copies the repo's mods and layouts into Herdr and checks the mods.
# Herdr's hot reload doesn't follow a symlinked mod folder (herdr-app 0.1.12), so a real copy is needed.
# Layouts have no `herdr-app check`: after a sync, `herdr-app status` lists any layout error.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
dest="$home/mods"
for m in "$root"/*/mods/*/; do
  name=$(basename "$m")
  [ -L "$dest/$name" ] && rm "$dest/$name"
  rsync -a --delete --exclude RECIPE.md --exclude preview.png --exclude gpui-kit.d.ts "$m" "$dest/$name/"
  herdr-app check "$dest/$name"
done
for l in "$root"/layouts/*.json; do
  cp "$l" "$home/layouts/"
done
# The corral command, where it is installed: refresh a copy of ours, never put one there. A link (into this
# repo, say) or another program of that name is left alone.
bin="$HOME/.local/bin/corral"
if [ -f "$bin" ] && [ ! -L "$bin" ] && grep -q 'Corral Board from a terminal' "$bin"; then
  cp "$root/corral-board/bin/corral" "$bin.new" && chmod +x "$bin.new" && mv "$bin.new" "$bin"
fi
