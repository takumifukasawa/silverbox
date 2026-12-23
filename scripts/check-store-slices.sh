#!/usr/bin/env bash
# store-split (docs/spec/store-split.md, acceptance 5): slice files must not
# import each other; cross-slice calls go through get().
set -u
dir=src/renderer/store/slices
[ -d "$dir" ] || exit 0
bad=$(grep -nE "from ['\"]\./[A-Za-z]+Slice['\"]|from ['\"]\.\./slices/" "$dir"/*.ts 2>/dev/null)
if [ -n "$bad" ]; then
  echo "$bad"
  echo 'A slice imports another slice. Call the other slice through get() instead, or move the shared helper to storeContext.ts / graphOps.ts (docs/spec/store-split.md).'
  exit 1
fi
