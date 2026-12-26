# SPDX-License-Identifier: AGPL-3.0-only
"""python text-font.py: src/styles/fonts/peoples-text.woff2, the reading font, from Familjen Grotesk (OFL). Changes: a heavier bold than the original has (its bold
drawing pushed on by a third), a lighter middle, and taller lines."""
import os; from fontTools.ttLib import TTFont; import fontTools.varLib.builder
h=os.path.dirname(os.path.abspath(__file__)); K=1.35 # 1 = the original's bold, K = our heaviest
W={400:0,500:.2,600:.5,650:.68,700:.95,750:1.12,800:1.25,900:K} # css weight -> how far towards that bold
import sys; EXT='ext' in sys.argv # `python text-font.py ext`: the letters of other languages, peoples-text-ext.woff2
f=TTFont(h+'/fonts/familjen-grotesk-latin'+'-ext'*EXT+'-wght-normal.woff2'); f.flavor=None; OUT=h+'/../../src/styles/fonts/peoples-text'+'-ext'*EXT+'.woff2'
for g in f['gvar'].variations.values():
    for v in g: v.coordinates=type(v.coordinates)([None if c is None else (round(c[0]*K),round(c[1]*K)) for c in v.coordinates])
for t in('HVAR','GDEF'):
    for d in f[t].table.VarStore.VarData:
        d.Item=[[round(x*K) for x in i] for i in d.Item]; d.calculateNumShorts(optimize=False)
a=f['fvar'].axes[0]; a.maxValue=900; f['avar'].segments['wght']={-1.0:-1.0,**{(w-400)/500:t/K for w,t in W.items()}}
E=1240; f['head'].unitsPerEm=E; o=f['OS/2']; f['hhea'].ascent=o.sTypoAscender=o.usWinAscent=round(1.011*E); o.usWinDescent=round(.353*E); f['hhea'].descent=o.sTypoDescender=-o.usWinDescent; f['hhea'].lineGap=o.sTypoLineGap=0
del f['STAT']; f['fvar'].instances=[]
for n in(1,4,16): f['name'].setName('Peoples Text',n,3,1,0x409)
f['name'].setName('PeoplesText',6,3,1,0x409); f.flavor='woff2'; f.save(OUT); print(os.path.getsize(OUT))
