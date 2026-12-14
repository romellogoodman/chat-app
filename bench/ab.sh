#!/bin/sh
# Interleaved A/B: runs the benchmark alternately in two built checkouts so machine load drifts
# hit both sides equally. Usage: bench/ab.sh <dirA> <dirB> <label> [rounds] [run.mjs args...]
# Each checkout must have node_modules and a fresh `npm run build`.
A=$1; B=$2; LABEL=$3; ROUNDS=${4:-2}; shift 4 2>/dev/null || shift $#
i=1
while [ $i -le $ROUNDS ]; do
  for side in A B; do
    dir=$A; [ $side = B ] && dir=$B
    echo "== $side round $i ($dir)"
    (cd "$dir" && node bench/run.mjs "$LABEL-$side-$i" "$@" 2>&1 | grep -v "CVDisplay\|^\[pid\|launching")
  done
  i=$((i + 1))
done
