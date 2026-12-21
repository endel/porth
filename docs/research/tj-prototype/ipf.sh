#!/bin/bash
# ipf.sh <cmd...>: M instructions a step, steps 180..480 minus 180..330
run() { FRAMES=$1 /usr/bin/time -l "${@:2}" 2>&1 >/dev/null | awk '/instructions retired/ {print $1}'; }
a=$(run 150 "$@"); b=$(run 300 "$@"); echo "$(( (b - a) / 150 / 1000000 )) M/step  $*"
