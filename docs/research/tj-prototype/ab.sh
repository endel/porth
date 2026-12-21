#!/bin/bash
# ab.sh N bin... : alternating cycle measurements (cpf.sh), min and median M cycles a step per binary
n=$1; shift
for i in $(seq $n); do for b in "$@"; do ./cpf.sh $b; done; done | awk '{c[$5]=c[$5]" "$1; i[$5]=$3} END {for (b in c) {k=split(c[b],a," "); for(x=1;x<=k;x++)for(y=x+1;y<=k;y++)if(a[y]+0<a[x]+0){t=a[x];a[x]=a[y];a[y]=t}; printf "%-28s min %4d  median %4d Mcyc  %d Minstr  (%s)\n", b, a[1], a[int((k+1)/2)], i[b], c[b]}}'
