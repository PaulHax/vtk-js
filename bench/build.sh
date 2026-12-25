#!/bin/bash
# build.sh <base checkout> <new checkout>: one page per vtk.js checkout. Both need their node_modules (npm ci).
set -e
here=$(cd "$(dirname "$0")" && pwd)
build() {
  tree=$(cd "$2" && pwd)
  (cd "$tree" && VTK_TREE=$tree BENCH_OUT=$here/dist/$1 npx --no-install vite build --config "$here/vite.config.mjs")
  git -C "$tree" log -1 --format='%h %s' > "$here/dist/$1/commit.txt"
  echo "$1: $(cat "$here/dist/$1/commit.txt")"
}
build base "$1"
build new "$2"
