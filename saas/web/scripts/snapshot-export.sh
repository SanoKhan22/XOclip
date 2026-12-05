#!/bin/sh
# Keep a known-good copy of the static export so a frontend rollback does not
# need a rebuild. `saas/web/out` is gitignored, so without this the only way back
# from a bad export is `git archive` plus a full install and build.
#
# Usage, from `saas/web`:
#   npm run export:snapshot          # snapshot the current out/
#   npm run export:snapshot -- list  # list snapshots
#   npm run export:snapshot -- restore <name>
#
# The manifest records the commit AND whether the tree was dirty, because the
# export can be built from uncommitted files. A commit hash alone would claim
# provenance the build does not have. The chunk name of the shared bundle is also
# recorded, since it changes whenever the build changes and is visible in the
# served HTML.

set -eu

cd "$(dirname "$0")/.."
OUT=out
STORE=out-releases
REPO=$(git rev-parse --show-toplevel 2>/dev/null || echo "")

list() {
  [ -d "$STORE" ] || { echo "No snapshots yet. Run: npm run export:snapshot"; exit 0; }
  for d in "$STORE"/*/; do
    [ -d "$d" ] || continue
    name=$(basename "$d")
    size=$(du -sh "$d" 2>/dev/null | cut -f1)
    chunk=$(sed -n 's/^shared_chunk: //p' "$d/MANIFEST" 2>/dev/null | head -1)
    dirty=$(sed -n 's/^dirty: //p' "$d/MANIFEST" 2>/dev/null | head -1)
    printf '%-26s %-6s dirty=%-5s %s\n' "$name" "$size" "${dirty:-?}" "${chunk:-?}"
  done
}

restore() {
  target="$STORE/$1"
  [ -d "$target" ] || { echo "No snapshot named '$1'. Run: npm run export:snapshot -- list" >&2; exit 1; }
  if [ -d "$OUT" ]; then
    previous="$STORE/replaced-$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$OUT" "$previous"
    echo "Previous export kept at $previous"
  fi
  cp -R "$target" "$OUT"
  rm -f "$OUT/MANIFEST"
  echo "Restored $OUT from $1"
  echo "The nginx container keeps the old directory inode, so restart it to serve the restored files:"
  echo "  docker restart xoclip-creator-local"
}

case "${1:-snapshot}" in
  list) list ;;
  restore)
    [ $# -ge 2 ] || { echo "Usage: npm run export:snapshot -- restore <name>" >&2; exit 1; }
    restore "$2"
    ;;
  snapshot)
    [ -d "$OUT" ] || { echo "No $OUT to snapshot. Build first: npm run build -- --webpack" >&2; exit 1; }
    commit=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
    if [ -n "$REPO" ] && [ -n "$(git status --porcelain -- saas/web 2>/dev/null)" ]; then
      dirty=yes
    else
      dirty=no
    fi
    chunk=$(grep -o '/_next/static/chunks/[0-9]*-[a-f0-9]*\.js' "$OUT/index.html" 2>/dev/null | head -1 | sed 's#.*/##')
    name="$(date -u +%Y%m%dT%H%M%SZ)-$commit"
    dest="$STORE/$name"
    mkdir -p "$dest"
    cp -R "$OUT"/. "$dest"/
    cat > "$dest/MANIFEST" <<EOF
name: $name
created_utc: $(date -u +%Y-%m-%dT%H:%M:%SZ)
commit: $commit
dirty: $dirty
shared_chunk: ${chunk:-unknown}
source_url: ${XOCLIP_EXPORT_SOURCE_URL:-unset}
built_by: npm run build -- --webpack
note: dirty=yes means the export was built with uncommitted files, so the commit alone does not describe it.
EOF
    printf 'Snapshot written: %s (%s, dirty=%s)\n' "$name" "$(du -sh "$dest" | cut -f1)" "$dirty"
    echo "Restore with: npm run export:snapshot -- restore $name"
    ;;
  *)
    echo "Usage: npm run export:snapshot [list | restore <name>]" >&2
    exit 1
    ;;
esac
