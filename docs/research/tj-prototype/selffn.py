import re,collections,sys
lines=open(sys.argv[1]).read().split('\n')
start=next(i for i,l in enumerate(lines) if 'Main Thread' in l or 'main-thread' in l)
end=next((i for i in range(start+1,len(lines)) if re.match(r'^\s{4}\d+ Thread_',lines[i])), len(lines))
nodes=[]
for l in lines[start+1:end]:
    m=re.match(r'^([\s+!:|]*?)(\d+) (.*)$',l)
    if not m: continue
    nodes.append((len(m.group(1)),int(m.group(2)),m.group(3).split()[0]))
fs=collections.Counter()
for i,(d,n,fn) in enumerate(nodes):
    ch=0
    if i+1<len(nodes) and nodes[i+1][0]>d:
        cd=nodes[i+1][0]; j=i+1
        while j<len(nodes) and nodes[j][0]>d:
            if nodes[j][0]==cd: ch+=nodes[j][1]
            j+=1
    if n-ch>0: fs[fn]+=n-ch
tot=sum(fs.values()); print('total',tot)
for fn,c in fs.most_common(int(sys.argv[2]) if len(sys.argv)>2 else 40): print(c, round(100*c/tot,1), fn[:90])
