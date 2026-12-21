#!/bin/bash
# mk.sh <out> [VAR=val...]: generate typed crashcat functions from training, build crashcat with them (spec60 too)
set -e
T=/private/tmp/claude-501/s/983276296533/scratchpad/tj H=/private/tmp/claude-501/s/983276296533/scratchpad/hl/t
export PATH=~/.nvm/versions/node/v26.13.0/bin:$PATH
out=$1; shift
export TJ_METHODS=${TJ_METHODS-addHit,setup,finalizeAndCreateConstraints,shouldEarlyOut,visit} TJ_PREPARED=$T/prep/crashcat.mjs
node $T/tj.mjs $T/cc-trained.json $H/node_modules/crashcat/dist/index.js "${TJ_LIST:-$(cat $H/spec60.txt)}" $T/cc-names.json > $T/$out.c 2> $T/$out.tjlog
FNS=$(python3 -c "
import json,sys; d=json.load(open('$T/cc-names.json')); full={f['name'] for f in d['funcs']}
ts=[l.split(': ')[1] for l in open('$T/$out.tjlog') if l.endswith(': typed\n')]
print(','.join([t+'#m1ilssv1' if t+'#m1ilssv1' in full else t for t in ts if '@' not in t] + [t for t in ts if '@' in t]))")
echo "$out: $(grep -c ': typed' $T/$out.tjlog) typed"
cd $H && ./build.sh $out cc.js PORF_SPEC="${SPEC:-$(cat spec60.txt)}" PORF_SHARE_SITES=1 PORF_SPEC_MAX=100000 PORF_FAST_LOOPS=0 PORF_TJ=$T/$out.c PORF_TJ_FNS="$FNS" "$@"
grep -m5 " error" $H/$out.log | cut -c1-250 || true
