#!/bin/bash
# sz.sh name=FLAG...: build each sizing variant of the default generator
export PATH=~/.nvm/versions/node/v26.13.0/bin:$PATH
cd /private/tmp/claude-501/s/983276296533/scratchpad/tj
L="$(paste -sd, allfns.txt)"
for v in "$@"; do TJ_FMIN=2 TJ_LIST="$L" ./mk.sh ${v%%=*} PORTH_CFLAGS="${v#*=}" | tail -1; done
