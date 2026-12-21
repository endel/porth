import re,sys,collections
lines=open(sys.argv[1]).read().split('\n')
start=next(i for i,l in enumerate(lines) if "main-thread" in l or "Main Thread" in l)
end=next(i for i in range(start+1,len(lines)) if re.match(r'^\s{4}\d+ Thread_',lines[i]))
pat=re.compile(r'^([\s+!:|]*)(\d+) (\S+).*?(\S+\.c(?:pp)?:\d+|\S+\.h:\d+)?$')
nodes=[]
for l in lines[start+1:end]:
    m=re.match(r'^([\s+!:|]*?)(\d+) (.*)$',l)
    if not m: continue
    d=len(m.group(1)); n=int(m.group(2)); rest=m.group(3)
    fn=rest.split()[0]; loc=re.search(r'(\S+:\d+)\s*$',rest)
    nodes.append((d,n,fn,loc.group(1) if loc else '?'))
selfc=collections.Counter(); fnself=collections.Counter()
for i,(d,n,fn,loc) in enumerate(nodes):
    ch=0; j=i+1
    while j<len(nodes) and nodes[j][0]>d:
        if nodes[j][0]==min(x[0] for x in nodes[i+1:j+1]): pass
        j+=1
    # children: direct depth = first child depth
    kids=[x for x in nodes[i+1:j]]
    if kids:
        cd=kids[0][0]; ch=sum(x[1] for x in kids if x[0]==cd)
    s=n-ch
    if s>0: selfc[(fn,loc.split('/')[-1])]+=s; fnself[fn]+=s
tot=sum(selfc.values())
print('total',tot)
for (fn,loc),c in selfc.most_common(int(sys.argv[2]) if len(sys.argv)>2 else 40): print(c, round(100*c/tot,1), fn[:60], loc)
