# annot.py <bin> <sym>: disassembly of sym with leaf-sample counts
import sys,subprocess,pickle,re
st=pickle.load(open('addr.pkl','rb'))
nm=[l.split() for l in open(sys.argv[1].split('/')[0]+'.nm')]
nm=[(int(x[0],16),x[2]) for x in nm if len(x)>=3]
i=[k for k,(a,n) in enumerate(nm) if n=='_'+sys.argv[2]][0]; lo,hi=nm[i][0],nm[i+1][0]
dis=subprocess.run(['otool','-tvV','-p','_'+sys.argv[2],sys.argv[1]],capture_output=True,text=True).stdout.split('\n')
tot=0; out=[]
for l in dis:
    m=re.match(r'^([0-9a-f]{8,})\s+(.*)',l)
    if not m: continue
    a=int(m.group(1),16)
    if a>=hi: break
    c=st.get(a,0); tot+=c; out.append((a-lo,c,m.group(2)))
print('total',tot)
pickle.dump(out,open('annot.pkl','wb'))
for off,c,ins in out: print(f"{off:6x} {c:4} {ins}")
