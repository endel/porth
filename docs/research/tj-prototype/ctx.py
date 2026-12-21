import pickle,sys
out=pickle.load(open('annot.pkl','rb'))
for r in sys.argv[1:]:
    lo,hi=(int(x,16) for x in r.split('-'))
    for off,c,ins in out:
        if lo<=off<=hi: print(f'{off:6x} {c:4} {ins}')
    print('---')
