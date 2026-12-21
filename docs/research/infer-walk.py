import json,collections
R=json.load(open('infer.json')); r={x['key']:x for x in R}
def walk(k,path,seen,bad):
    if k in seen: return
    seen.add(k); x=r[k]
    if x['esc']: bad.append((path,k,'escaped',x.get('why'))); return
    if k.startswith('a:'):
        el=set(x['elems'].split('|'))-{'undef?',''}
        if el!={'num'} and not all(e.startswith(('o:','a:')) for e in el): bad.append((path,k,'elems',x['elems']))
        for e in el:
            if e in r: walk(e,path+'[]',seen,bad)
    elif k.startswith('o:'):
        if x['added']: bad.append((path,k,'fields added',x['added']))
        for f,v in x['fields'].items():
            for e in v.split('|'):
                if e in r: walk(e,path+'.'+f,seen,bad)
for x in R:
    f=x.get('fields',{})
    if x['key'].startswith('o:') and 'contactConstraints' in f and 'bodies' in f and not x['esc']:
        print('world', x['key'])
        for name in ('contactConstraints','bodies'):
            for s in f[name].split('|'):
                if s not in r: continue
                for p in (r[s]['fields'].get('pool') or '').split('|'):
                    if p not in r: continue
                    for e in set(r[p]['elems'].split('|'))-{'undef','undef?',''}:
                        if e in r:
                            bad=[]; seen=set(); walk(e,name,seen,bad)
                            print(f'  {name} element {e}: {len(seen)} sites reachable, {len(bad)} not provable')
                            for b in bad[:6]: print('    ',b)
print('escaped sites:', sum(1 for x in R if x['esc']))
