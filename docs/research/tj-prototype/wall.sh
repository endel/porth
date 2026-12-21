#!/bin/bash
# wall.sh N bin... : ms a step (frames 180..480), alternating, N rounds; "chrome" runs chrome.sh; min and median
cd /private/tmp/claude-501/s/983276296533/scratchpad/hl/t
n=$1; shift; o=$(mktemp)
for i in $(seq $n); do for b in "$@"; do
  if [ "$b" = chrome ]; then v=$(./chrome.sh | grep -o '[0-9.]* ms' | cut -d' ' -f1); else v=$(./$b/cc 2>&1 | tail -1 | grep -o '[0-9.]* ms' | cut -d' ' -f1); fi
  echo "$b $v" >> $o; done; done
python3 - $o "$@" <<'P'
import sys,statistics as s
rows=[l.split() for l in open(sys.argv[1]) if len(l.split())==2]
for b in sys.argv[2:]:
    v=[float(x) for k,x in rows if k==b]; print(f'{b:8} min {min(v):6.2f}  median {s.median(v):6.2f}  ', ' '.join(map(str,v)))
P
rm -f "$o"
