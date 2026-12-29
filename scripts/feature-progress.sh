#!/usr/bin/env bash
# Counts the checklist in docs/FEATURES.md and writes its progress table.
# Usage: scripts/feature-progress.sh
set -euo pipefail
cd "$(dirname "$0")/.."
f=docs/FEATURES.md

awk '
  function row(name, a, b) { return sprintf("| %s | %d | %d | %d%% |\n", name, a, b, int(a * 100 / b + 0.5)) }
  NR == FNR {
    if (/^## /) area = substr($0, 4)
    if (/^- \[[x ]\] /) {
      if (!(area in all)) order[++n] = area
      all[area]++; total++
      if (/^- \[x\] /) { done[area]++; have++ }
    }
    next
  }
  /<!-- progress:start -->/ {
    print
    printf "\n| Area | Done | Items | |\n|---|---|---|---|\n"
    for (i = 1; i <= n; i++) printf "%s", row(order[i], done[order[i]], all[order[i]])
    printf "%s\n", row("**Total**", have, total)
    skip = 1
  }
  /<!-- progress:end -->/ { skip = 0 }
  !skip
' "$f" "$f" > "$f.tmp"
mv "$f.tmp" "$f"
sed -n '/progress:start/,/progress:end/p' "$f"
