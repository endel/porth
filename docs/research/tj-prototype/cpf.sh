#!/bin/bash
# cpf.sh <cmd...>: M cycles and M instructions a step (steps 180..480 minus 180..330)
run() { FRAMES=$1 /usr/bin/time -l "${@:2}" 2>&1 >/dev/null | awk '/instructions retired/ {i=$1} /cycles elapsed/ {c=$1} END {print c, i}'; }
read c1 i1 < <(run 150 "$@"); read c2 i2 < <(run 300 "$@")
echo "$(( (c2 - c1) / 150 / 1000000 )) Mcyc $(( (i2 - i1) / 150 / 1000000 )) Minstr  $*"
