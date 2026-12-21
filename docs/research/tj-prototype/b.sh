#!/bin/bash
# b.sh <out> [VAR=value...]: the solver bench, speculated, with the best switches
out=$1; shift
export PATH=~/.nvm/versions/node/v26.13.0/bin:$PATH
env PORF_SPEC_TB8=1 PORF_SPEC_MAX=100000 PORF_SHARE_SITES=1 PORF_FAST_LOOPS=0 PORF_SPEC=solve "$@" node /Users/endel/Projects/porth/bin/porth.js build sl.js --release --porffor=--compact-elements --porffor=--cold-slow-paths --porffor=--bigint-by-function --porffor=--bigint-by-unit $PFLAGS -o $out --name sl > $out.log 2>&1 || { grep -m3 "error" $out.log | cut -c1-300; exit 1; }
