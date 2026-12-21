#!/bin/bash
# iprof.sh <bin-dir>: 10 s Time Profiler of the steady state, leaf samples per address into addr.pkl (then annot.py <dir>/cc <sym>)
b=$1; set -e
nm -n $b/cc > $b.nm
FRAMES=100000 ./$b/cc >/dev/null 2>&1 & p=$!
sleep 3
rm -rf "/private/tmp/claude-501/s/983276296533/scratchpad/hl/t/$b.trace"
xctrace record --template 'Time Profiler' --attach $p --time-limit 10s --output $b.trace >/dev/null 2>&1 || true
kill $p 2>/dev/null || true
xctrace export --input $b.trace --xpath '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]' > $b.xml
# slide: a named tj_ frame's address against nm's
python3 - $b <<'P'
import re,sys
b=sys.argv[1]; x=open(b+'.xml').read()
nm={l.split()[2]:int(l.split()[0],16) for l in open(b+'.nm') if len(l.split())>=3}
import collections
c=collections.Counter()
for m in re.finditer(r'<frame id="\d+" name="(tj_[^"]+)" addr="0x([0-9a-f]+)"',x):
    n='_'+m.group(1)
    if n in nm: d=int(m.group(2),16)-nm[n]; c[d-d%16384]+=1
s=c.most_common(1)[0][0]; open('slide.txt','w').write(str(s)); print('slide',s,c.most_common(3))
P
python3 tpaddr.py $b.xml $b.nm slide.txt
