#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
stage_dir=.cloudflare/site-assets

rm -rf "$stage_dir"
mkdir -p "$stage_dir/assets"
cp styles.css app.js "$stage_dir/"
node scripts/build-ports.mjs index.html "$stage_dir/index.html" "$@"
cp assets/icon.png "$stage_dir/assets/"

# Serve both / and /index.html directly without adding extensionless aliases.
printf '/ /index.html 200\n' > "$stage_dir/_redirects"
