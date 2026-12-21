#!/bin/bash
# build.sh <out> <entry> [extra env...]: porth release build with the best flags
export PATH=~/.nvm/versions/node/v26.13.0/bin:$PATH
out=$1 entry=$2; shift 2
env "$@" node /Users/endel/Projects/porth/bin/porth.js build $entry --release --porffor=--fast-leaves --porffor=--compact-elements --porffor=--cold-slow-paths --porffor=--bigint-by-function --porffor=--bigint-by-unit $PFLAGS -o $out --name ${entry%.js} > $out.log 2>&1
echo "$out: $(tail -1 $out.log)"
