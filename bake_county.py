
import json, numpy as np
from PIL import Image, ImageDraw
base='/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026/'
geo=json.load(open(base+'web/data/county.min.geojson'))
W=H=3072
LON0,LON1=118.0,123.0
LAT0,LAT1=27.0,31.25
img=Image.new('L',(W,H),255)
dr=ImageDraw.Draw(img)
names=[]
feats=sorted(geo['features'], key=lambda f: str(f['properties']['adcode']))
for i,f in enumerate(feats):
    names.append([str(f['properties']['adcode']), f['properties']['name']])
    g=f['geometry']
    polys=g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
    for poly in polys:
        for k,ring in enumerate(poly):
            pts=[((x-LON0)/(LON1-LON0)*(W-1), (LAT1-y)/(LAT1-LAT0)*(H-1)) for x,y in ring]
            dr.polygon(pts, fill=255 if k>0 else i)
img.save(base+'web/data/county-index.png')
json.dump(names, open(base+'web/data/county-index.json','w'), ensure_ascii=False)
a=np.asarray(img); print('distinct',len(np.unique(a)),'counties',len(names))
