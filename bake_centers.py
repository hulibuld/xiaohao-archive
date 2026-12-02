import json
base='/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026/'
gj=json.load(open(base+'web/data/county.min.geojson'))
out=[]
for f in gj['features']:
    p=f['properties']; g=f['geometry']
    polys=g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
    best=None; bestn=-1
    for poly in polys:
        ring=poly[0]
        if len(ring)>bestn: bestn=len(ring); best=ring
    # 面积加权质心（最大多边形外环，用平面近似）
    A=0; cx=0; cy=0
    for i in range(len(best)-1):
        x0,y0=best[i][:2]; x1,y1=best[i+1][:2]
        cr=x0*y1-x1*y0
        A+=cr; cx+=(x0+x1)*cr; cy+=(y0+y1)*cr
    if abs(A)<1e-12:
        cx=sum(pt[0] for pt in best)/len(best); cy=sum(pt[1] for pt in best)/len(best)
    else:
        cx=cx/(3*A); cy=cy/(3*A)
    out.append({'adcode':str(p['adcode']),'name':p['name'],'lon':round(cx,5),'lat':round(cy,5)})
json.dump(out, open(base+'web/data/county-centers.json','w'), ensure_ascii=False)
print(len(out), out[:3])
