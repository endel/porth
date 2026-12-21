#!/bin/bash
# exmk.sh <out> [VAR=val...]: the crashcat example (index.html) built with the typed tier trained on its own crashcat
set -e
S=/private/tmp/claude-501/s/983276296533/scratchpad; T=$S/tj; E=$S/ex; H=$S/hl/t
R=/Users/endel/Projects/porth/examples/node_modules/crashcat/dist/index.js
export PATH=~/.nvm/versions/node/v26.13.0/bin:$PATH
out=$1; shift
export TJ_METHODS=${TJ_METHODS-addHit,setup,finalizeAndCreateConstraints,shouldEarlyOut,visit} TJ_PREPARED=$E/prep/crashcat.mjs
export PORTH_PORFFOR=$S/porffor-tj TJ_NUMS=1 PORF_HOLE_NAN=1 PORF_KINDS=1 TJ_KINDS=1 PORF_OBJS=1 TJ_OBJS=1 TJ_KINDS_ARR=1 TJ_KINDS_ARR_SKIP=point TJ_FMIN=2
env "$@" node $T/tj.mjs $E/ex-trained.json $R "$(paste -sd, $T/allfns.txt)" $E/ex-names.json > $E/$out.c 2> $E/$out.tjlog
FNS=$(python3 -c "
import json; d=json.load(open('$E/ex-names.json')); full={f['name'] for f in d['funcs']}
ts=[l.split(': ')[1] for l in open('$E/$out.tjlog') if l.endswith(': typed\n')]
print(','.join([t+'#m1976zd4' for t in ts if t+'#m1976zd4' in full] + [t for t in ts if '@' in t]))  # a bare name would match three.js's too")
echo "$out: $(grep -c ': typed' $E/$out.tjlog) typed"
cd /Users/endel/Projects/porth/examples/crashcat
env PORF_SPEC="$(cat $H/spec60.txt)" PORF_SHARE_SITES=1 PORF_SPEC_MAX=100000 PORF_FAST_LOOPS=0 PORF_TJ=$E/$out.c PORF_TJ_FNS="$FNS" "$@" \
  node ../../bin/porth.js build index.html --release --porffor=--fast-leaves --porffor=--compact-elements --porffor=--cold-slow-paths --porffor=--bigint-by-function --porffor=--bigint-by-unit -o $E/$out > $E/$out.log 2>&1 || true
tail -1 $E/$out.log; grep -m5 " error" $E/$out.log | cut -c1-250 || true
