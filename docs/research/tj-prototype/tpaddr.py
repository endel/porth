# tpaddr.py <trace.xml> <nm> <slide>: leaf sample counts per static address
import re,sys,collections,pickle
x=open(sys.argv[1]).read(); slide=int(open(sys.argv[3]).read())
frames={}; bts={}; cnt=collections.Counter()
for m in re.finditer(r'<frame id="(\d+)" name="([^"]*)" addr="0x([0-9a-f]+)"',x): frames[m.group(1)]=int(m.group(3),16)
for row in re.finditer(r'<row>(.*?)</row>',x,re.S):
    r=row.group(1)
    m=re.search(r'<backtrace id="(\d+)"[^>]*>\s*<frame (?:id="(\d+)"|ref="(\d+)")',r)
    if m: bts[m.group(1)]=frames[m.group(2) or m.group(3)]; cnt[bts[m.group(1)]]+=1; continue
    m=re.search(r'<backtrace ref="(\d+)"',r)
    if m: cnt[bts[m.group(1)]]+=1
st={a-slide-1:c for a,c in cnt.items()}
pickle.dump(st,open('addr.pkl','wb')); print(sum(st.values()),'samples')
