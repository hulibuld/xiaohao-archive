# -*- coding: utf-8 -*-
"""bake_ndvi_hires.py — Sentinel-2 L2A 10 m COG（element84 earth-search 匿名 STAC）
逐年生长季 NDVI 合成，替换 MODIS 250 m。每县_tile 取云量最小的景，SCL 云掩膜挖掉的
洞用同 tile 次优景补；拼到浙江 bbox 的 3072×3072 Mercator 网格，调色板 PNG 控体积。
输出 layer-ndvi-YYYY.png + layer-ndvi.png（最新年兜底）+ layer-ndvi-years.json
（每年记录拼合景的日期区间与 tile 数，供图例如实注明）。
用法: bake_ndvi_hires.py [--years 2025,2026] [--out DIR] [--workers 4]
"""
import argparse, json, math, os, sys, time
import numpy as np
import rasterio
from rasterio.vrt import WarpedVRT
from rasterio.enums import Resampling
from rasterio.warp import transform_bounds
from rasterio.transform import from_bounds
from PIL import Image
from concurrent.futures import ThreadPoolExecutor

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
LON0, LON1, LAT0, LAT1 = 118.0, 123.0, 27.0, 31.25
OUT = 3072
YEARS = list(range(2018, 2027))
STAC = 'https://earth-search.aws.element84.com/v1/search'
R = 6378137.0
CLOUD_MASK = {1, 3, 8, 9, 10}   # SCL: 饱和/云影/中云/高云/卷云
RAMP = [(0.0, (239, 230, 212)), (1 / 3, (207, 217, 168)),
        (2 / 3, (121, 163, 92)), (1.0, (47, 107, 58))]
NLEV = 96


def merc(lon, lat):
    x = math.radians(lon) * R
    y = R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    return x, y


X0, Y1 = merc(LON0, LAT1)
X1, Y0 = merc(LON1, LAT0)
TGT = from_bounds(X0, Y0, X1, Y1, OUT, OUT)


def ramp_color(t):
    for i in range(1, len(RAMP)):
        if t <= RAMP[i][0]:
            t0, c0 = RAMP[i - 1]
            t1, c1 = RAMP[i]
            f = (t - t0) / (t1 - t0)
            return tuple(int(round(c0[k] + (c1[k] - c0[k]) * f)) for k in range(3))
    return RAMP[-1][1]


PALETTE = [ramp_color(i / (NLEV - 1)) for i in range(NLEV)] + [(0, 0, 0)]


def stac_scenes(year):
    import urllib.request
    # 服务端 limit>100 会 502；按 10 天窗口分页拉全生长季
    wins = []
    d0 = __import__('datetime').date(year, 6, 15)
    d1 = __import__('datetime').date(year, 9, 15)
    while d0 < d1:
        d2 = min(d0 + __import__('datetime').timedelta(days=10), d1)
        wins.append((d0.isoformat(), d2.isoformat()))
        d0 = d2
    feats = {}
    for a, b in wins:
        body = {
            'collections': ['sentinel-2-c1-l2a'],
            'bbox': [LON0, LAT0, LON1, LAT1],
            'datetime': f'{a}T00:00:00Z/{b}T23:59:59Z',
            'query': {'eo:cloud_cover': {'lt': 35}},
            'limit': 100,
        }
        d = None
        for attempt in range(3):
            try:
                req = urllib.request.Request(
                    STAC, data=json.dumps(body).encode(),
                    headers={'Content-Type': 'application/json',
                             'User-Agent': 'curl/8.7.1', 'Accept': 'application/json'})
                with urllib.request.urlopen(req, timeout=60) as r:
                    d = json.load(r)
                break
            except Exception:
                import subprocess, time as _t
                p = subprocess.run(['curl', '-s', '--max-time', '60', '-X', 'POST', STAC,
                                    '-H', 'Content-Type: application/json',
                                    '-d', json.dumps(body)], capture_output=True)
                if p.returncode == 0 and p.stdout.strip():
                    try:
                        d = json.loads(p.stdout)
                    except Exception:
                        d = None
                if d and d.get('features') is not None:
                    break
                d = None
                _t.sleep(2 * (attempt + 1))
        if not d:
            continue
        for f in d.get('features', []):
            feats[f['id']] = f
    tiles = {}
    for f in feats.values():
        tile = f['id'].split('_')[1]
        a = f['assets']
        if not all(k in a for k in ('red', 'nir', 'scl')):
            continue
        tiles.setdefault(tile, []).append({
            'id': f['id'],
            'date': f['properties']['datetime'][:10],
            'cloud': f['properties'].get('eo:cloud_cover', 100),
            'red': a['red']['href'], 'nir': a['nir']['href'], 'scl': a['scl']['href'],
        })
    for t in tiles:
        tiles[t].sort(key=lambda s: s['cloud'])
    return tiles


def window_for(src):
    b = transform_bounds(src.crs, 'EPSG:3857', *src.bounds, densify_pts=21)
    ix0, iy0 = ~TGT * (max(b[0], X0), min(b[3], Y1))
    ix1, iy1 = ~TGT * (min(b[2], X1), max(b[1], Y0))
    c0, r0 = int(math.floor(ix0)), int(math.floor(iy0))
    c1, r1 = int(math.ceil(ix1)), int(math.ceil(iy1))
    c0, r0 = max(0, c0), max(0, r0)
    c1, r1 = min(OUT, c1), min(OUT, r1)
    if c1 <= c0 or r1 <= r0:
        return None
    return ((r0, r1), (c0, c1))


def read_scene(sc, win):
    out = []
    for key, res in (('red', Resampling.average), ('nir', Resampling.average),
                     ('scl', Resampling.nearest)):
        with rasterio.open(sc[key]) as src:
            with WarpedVRT(src, crs='EPSG:3857', transform=TGT, width=OUT, height=OUT,
                           resampling=res, nodata=0) as vrt:
                out.append(vrt.read(1, window=win))
    red_dn, nir_dn, scl = out
    scale = 0.0001
    offset = -0.1
    red = red_dn.astype(np.float32) * scale + offset
    nir = nir_dn.astype(np.float32) * scale + offset
    good = (red_dn > 0) & (nir_dn > 0) & ~np.isin(scl, list(CLOUD_MASK))
    denom = nir + red
    ndvi = np.where(denom > 1e-6, (nir - red) / np.maximum(denom, 1e-6), np.nan)
    ndvi[~good] = np.nan
    return ndvi


def bake_year(year, workers):
    tiles = stac_scenes(year)
    if not tiles:
        print(year, 'NO SCENES', flush=True)
        return None
    mosaic = np.full((OUT, OUT), np.nan, np.float32)
    used = []

    def do_tile(item):
        tile, scenes = item
        ndvi_acc = None
        picked = []
        for sc in scenes[:3]:
            try:
                with rasterio.open(sc['red']) as src:
                    win = window_for(src)
                if win is None:
                    continue
                nd = read_scene(sc, win)
            except Exception as e:
                print(year, tile, sc['id'], 'ERR', repr(e)[:120], flush=True)
                continue
            if ndvi_acc is None:
                ndvi_acc = np.full((OUT, OUT), np.nan, np.float32)
            hole = np.isnan(ndvi_acc[win])
            fill = hole & ~np.isnan(nd)
            ndvi_acc[win][fill] = nd[fill]
            picked.append(sc)
            cover = float((~np.isnan(ndvi_acc[win])).mean())
            if cover > 0.985:
                break
        return tile, ndvi_acc, picked

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for tile, nd, picked in ex.map(do_tile, sorted(tiles.items())):
            if nd is None:
                continue
            take = np.isnan(mosaic) & ~np.isnan(nd)
            mosaic[take] = nd[take]
            used += picked
    valid = ~np.isnan(mosaic)
    valid &= mosaic >= 0.0          # 水体 NDVI<0：无植被观测，留灰
    t = np.clip(mosaic / 0.9, 0, 1)
    idx = np.clip((t * (NLEV - 1)).astype(np.int32), 0, NLEV - 1)
    idx[~valid] = NLEV
    pal = Image.new('P', (1, 1))
    flat = [c for rgb in PALETTE for c in rgb]
    pal.putpalette(flat)
    im = Image.fromarray(idx.astype(np.uint8), 'P')
    im.putpalette(flat)
    im.info['transparency'] = NLEV
    dates = sorted(s['date'] for s in used)
    meta = {'from': dates[0], 'to': dates[-1],
            'tiles': len({s['id'].split('_')[1] for s in used}), 'scenes': len(used),
            'gsd': 10, 'source': 'Sentinel-2 L2A'}
    return im, meta, round(float(valid.mean()) * 100, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--years', default=','.join(str(y) for y in YEARS))
    ap.add_argument('--out', default=f'{ROOT}/web/data')
    ap.add_argument('--workers', type=int, default=4)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    dates = {}
    for year in [int(y) for y in a.years.split(',')]:
        t0 = time.time()
        res = bake_year(year, a.workers)
        if res is None:
            continue
        im, meta, valid = res
        path = f'{a.out}/layer-ndvi-{year}.png'
        im.save(path, optimize=True, transparency=NLEV)
        dates[str(year)] = meta
        print(year, meta, 'valid', valid, '%', os.path.getsize(path), 'bytes',
              round(time.time() - t0, 1), 's', flush=True)
    if a.out.endswith('web/data'):
        with open(f'{a.out}/layer-ndvi-years.json', 'w') as f:
            json.dump(dates, f, ensure_ascii=False, indent=1)
        if '2026' in dates:
            import shutil
            shutil.copyfile(f'{a.out}/layer-ndvi-2026.png', f'{a.out}/layer-ndvi.png')
    else:
        with open(f'{a.out}/years.json', 'w') as f:
            json.dump(dates, f, ensure_ascii=False, indent=1)
    print('done', flush=True)


if __name__ == '__main__':
    main()