#!/usr/bin/env bash
# Every check that must pass before work is done. Runs at the end of each Claude turn
# (via .claude/hooks/on-stop.sh). Keep it under ~2 minutes.
# No `npm run build` here: the installed Chat.app serves this checkout's .next/, so a build
# changes what it shows. The verify skill covers the build.
cd "$(dirname "$0")/.." || exit 1
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
names=(); pids=()
# Each check runs in the background with its own log; they do not depend on each other.
run() { names+=("$1"); bash -c "$1" >"$tmp/${#pids[@]}" 2>&1 & pids+=($!); }

[ -d node_modules ] || npm ci --no-audit --no-fund || exit 1
run "npx tsc --noEmit"
run "npm run lint"
run "npm test"
[ -d desktop/node_modules ] && run "npm --prefix desktop test"

failed=()
for i in "${!pids[@]}"; do
  if wait "${pids[$i]}"; then echo "ok: ${names[$i]}"
  else failed+=("${names[$i]}"); echo "== ${names[$i]}"; tail -n 40 "$tmp/$i"; fi
done
if [ ${#failed[@]} -gt 0 ]; then echo "FAILED:"; printf '  %s
' "${failed[@]}"; exit 1; fi
echo "all checks passed"
