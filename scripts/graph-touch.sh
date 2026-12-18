#!/usr/bin/env bash
# Report notes an agent read or wrote, so Brain Graph 3D lights them up.
#
#   export GRAPH_VAULT=/path/to/vault
#   scripts/graph-touch.sh Projects/Apollo/status.md "People/Ada Lovelace.md"
#   scripts/graph-touch.sh -w Projects/Apollo/decisions.md     # mark as a write
#   scripts/graph-touch.sh "$GRAPH_VAULT/Notes/idea.md"        # absolute paths work too
#
# Paths can be vault-relative or absolute (inside the vault). Appends one JSON line
# per path to <vault>/.obsidian/plugins/brain-graph-3d/activity.jsonl and keeps the
# file short. It never touches the notes themselves.
set -euo pipefail

VAULT="${GRAPH_VAULT:?set GRAPH_VAULT to your vault folder}"
FILE="$VAULT/.obsidian/plugins/brain-graph-3d/activity.jsonl"
KIND="read"
if [[ "${1:-}" == "-w" ]]; then KIND="write"; shift; fi
if [[ $# -eq 0 ]]; then
  echo "usage: $0 [-w] <note path>..." >&2
  exit 1
fi
mkdir -p "$(dirname "$FILE")"

TS="$(($(date +%s) * 1000))"
for p in "$@"; do
  p="${p#"$VAULT"/}"                    # absolute -> vault-relative
  p="${p//\\/\\\\}"; p="${p//\"/\\\"}"  # JSON-escape backslashes and quotes
  printf '{"path":"%s","ts":%s,"kind":"%s"}\n' "$p" "$TS" "$KIND" >> "$FILE"
done

# Keep the last 500 lines.
if [[ $(wc -l < "$FILE") -gt 1000 ]]; then
  tail -n 500 "$FILE" > "$FILE.tmp" && mv "$FILE.tmp" "$FILE"
fi
