#!/bin/bash
# chrome.sh [warm] [frames]: cc.js in headless Chrome, its console line
cd /private/tmp/claude-501/s/983276296533/scratchpad/hl/t
C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
P=/private/tmp/claude-501/s/983276296533/scratchpad/chrome-prof
python3 -m http.server 8731 --bind 127.0.0.1 >/dev/null 2>&1 & s=$!
until curl -s -o /dev/null http://127.0.0.1:8731/chrome.html; do sleep 0.2; done
q="?warm=${1:-180}&frames=${2:-300}"
"$C" --headless=new --user-data-dir="$P" --no-first-run --disable-extensions --enable-logging=stderr --v=0 \
  --dump-dom "http://127.0.0.1:8731/chrome.html$q" 2>&1 >/dev/null | grep -o 'frames [0-9.]*\.\.[0-9]*: [0-9.]* ms a step, checksum [0-9.e-]*' 
kill $s
