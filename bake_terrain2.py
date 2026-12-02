import json, math, os, urllib.request
import numpy as np
from PIL import Image, ImageDraw

Z = 10
LON0, LON1 = 118.0, 123.0
LAT0, LAT1 = 27.0, 31.25
W = H = 768
CACHE = '/tmp/zj_dem_cache_z10'
os.makedirs(CACHE, exist_ok=True)

def tx(lon, z): return (lon + 180.0) / 360.0 * (2 ** z)
def ty(lat, z):
    r = math.radians(lat)
    return (1.0 - math.asinh(math.tan(r)) / math.pi) / 2.0 * (2 ** z)

x0 = int(math.floor(tx(LON0, Z))); x1 = int(math.floor(tx(LON1, Z)))
y0 = int(math.floor(ty(LAT1, Z))); y1 = int(math.floor(ty(LAT0, Z)))
nx = x1 - x0 + 1; ny = y1 - y0 + 1
print('tiles', nx, 'x', ny, flush=True)

mosaic = np.zeros((ny*256, nx*256), dtype=np.float32)
for j in range(ny):
    for i in range(nx):
        X, Y = x0+i, y0+j
        p = os.path.join(CACHE, '%d_%d_%d.png' % (Z,X,Y))
        if not os.path.exists(p):
            u = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/%d/%d/%d.png' % (Z,X,Y)
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(u, timeout=40) as r:
                        open(p,'wb').write(r.read())
                    break
                except Exception as e:
                    if attempt == 2: raise
        im = np.asarray(Image.open(p).convert('RGB'), dtype=np.float32)
        mosaic[j*256:(j+1)*256, i*256:(i+1)*256] = im[:,:,0]*256.0 + im[:,:,1] + im[:,:,2]/256.0 - 32768.0
    print('row', j, 'of', ny, flush=True)
print('mosaic', mosaic.shape, flush=True)

lons = np.linspace(LON0, LON1, W)
lats = np.linspace(LAT1, LAT0, H)
LX, LY = np.meshgrid(lons, lats)
GX = ((LX + 180.0)/360.0*(2**Z) - x0) * 256.0
LYr = np.radians(LY)
GY = ((1.0 - np.arcsinh(np.tan(LYr))/np.pi)/2.0*(2**Z) - y0) * 256.0
GX = np.clip(GX, 0, mosaic.shape[1]-1.001)
GY = np.clip(GY, 0, mosaic.shape[0]-1.001)
gxi = np.floor(GX).astype(int); gyi = np.floor(GY).astype(int)
fx = GX-gxi; fy = GY-gyi
elev = (mosaic[gyi, gxi]*(1-fx)*(1-fy) + mosaic[gyi, gxi+1]*fx*(1-fy)
        + mosaic[gyi+1, gxi]*(1-fx)*fy + mosaic[gyi+1, gxi+1]*fx*fy)
elev = np.clip(elev, 0, 2200)
print('elev min/max', float(elev.min()), float(elev.max()), 'mean', float(elev.mean()), flush=True)

hm = (elev / 2200.0 * 65535.0).astype('<u2')
out = '/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026/web/data'
open(os.path.join(out,'heights-768.bin'),'wb').write(hm.tobytes())
print('heights bytes', os.path.getsize(os.path.join(out,'heights-768.bin')), flush=True)

json.dump({'w':W,'h':H,'lon0':LON0,'lon1':LON1,'lat0':LAT0,'lat1':LAT1,'maxElev':2200,'z':Z}, open(os.path.join(out,'terrain.json'),'w'))
np.save('/tmp/zj_elev_768.npy', elev)
print('ok phase1', flush=True)
