# -*- coding: utf-8 -*-
"""depatch_local.py — 消除 MVC 残洞插补留下的平整斑块。
检测低局部方差（平涂）区域，用同年 MODIS 250m 真实观测的色彩反解 NDVI 替换，
使填洞区带有自然区域起伏而非平涂矩形。只改平涂像素，真实 MVC 纹理不动。
用法: python3 depatch_local.py [--years 2018,...]
"""
import argparse
import io
import json
import math
import os
import urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image
import importlib.util

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
spec = importlib.util.spec_from_file_location('b', f'{ROOT}/data/scripts/bake_ndvi_titiler.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)

LON0, LON1, LAT0, LAT1 = 118.0, 123.0, 27.0, 31.25
OUT = 6144
Z = 9
BASE = ('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/'
        'MODIS_Terra_L3_NDVI_16Day/default/{date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png')
CANDIDATES = ['07-28', '07-27', '07-12', '07-11', '08-05', '08-04']


def merc_x(lon):
    return (lon + 180.0) / 360.0 * (1 << Z)


def merc_y(lat):
    r = math.radians(lat)
    return (1.0 - math.asinh(math.tan(r)) / math.pi) / 2.0 * (1 << Z)


x0f, x1f = merc_x(LON0), merc_x(LON1)
y0f, y1f = merc_y(LAT1), merc_y(LAT0)
tx0, tx1 = int(math.floor(x0f)), int(math.floor(x1f))
ty0, ty1 = int(math.floor(y0f)), int(math.floor(y1f))
W = (tx1 - tx0 + 1) * 256
H = (ty1 - ty0 + 1) * 256


def fetch_tile(args):
    date, tx, ty = args
    url = BASE.format(date=date, z=Z, y=ty, x=tx)
    try:
        with urllib.request.urlopen(url, timeout=45) as r:
            buf = r.read()
        return (tx, ty, Image.open(io.BytesIO(buf)).convert('RGBA'))
    except Exception:
        return (tx, ty, None)


def modis_field(year):
    date = None
    cx, cy = int(merc_x(120.5)), int(merc_y(29.125))
    for md in CANDIDATES:
        d = f'{year}-{md}'
        _, _, im = fetch_tile((d, cx, cy))
        if im is not None and (np.asarray(im)[:, :, 3] > 0).mean() > 0.2:
            date = d
            break
    if not date:
        return None
    jobs = [(date, tx, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]
    mos = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    with ThreadPoolExecutor(max_workers=12) as ex:
        for tx, ty, im in ex.map(fetch_tile, jobs):
            if im is not None:
                mos.paste(im, ((tx - tx0) * 256, (ty - ty0) * 256))
    return np.asarray(mos.resize((OUT, OUT), Image.LANCZOS), dtype=np.float32)


def box_sum(a, k):
    r = k // 2
    p = np.pad(a, ((r, r), (r, r)), mode='constant')
    c = p.cumsum(0).cumsum(1)
    c = np.pad(c, ((1, 0), (1, 0)), mode='constant')
    return c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]


def flat_mask(ndvi, valid, k=7, thr=0.012):
    a = np.where(valid, ndvi, 0.0)
    cnt = box_sum(valid.astype(np.float32), k)
    s1 = box_sum(a, k)
    s2 = box_sum(a * a, k)
    cnt = np.maximum(cnt, 1)
    m1 = s1 / cnt
    m2 = s2 / cnt
    std = np.sqrt(np.maximum(m2 - m1 * m1, 0))
    flat = valid & (std < thr)
    for _ in range(2):
        flat = flat | np.roll(flat, 1, 0) | np.roll(flat, -1, 0) | np.roll(flat, 1, 1) | np.roll(flat, -1, 1)
    return flat & valid


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--years', default=','.join(str(y) for y in range(2018, 2027)))
    a = ap.parse_args()
    with open(f'{ROOT}/web/data/layer-ndvi-years.json') as f:
        years = json.load(f)
    for y in [int(v) for v in a.years.split(',')]:
        meta = years.get(str(y))
        if not isinstance(meta, dict):
            print(y, 'skip MODIS', flush=True)
            continue
        png = f'{ROOT}/web/data/layer-ndvi-{y}.png'
        im = Image.open(png)
        if im.mode != 'P':
            print(y, 'skip not P', flush=True)
            continue
        nlev = len(im.getpalette()) // 3 - 1
        idx = np.array(im)
        valid = idx < nlev
        ndvi = np.where(valid, idx.astype(np.float32) / (nlev - 1) * 0.9, np.nan)
        flat = flat_mask(ndvi, valid)
        nf = int(flat.sum())
        if nf == 0:
            print(y, 'no flat', flush=True)
            continue
        mf = modis_field(y)
        if mf is None:
            print(y, 'no MODIS', flush=True)
            continue
        pal = np.array([b.ramp_color(i / (nlev - 1), nlev) for i in range(nlev)], np.float32)
        ys, xs = np.nonzero(flat)
        cols = mf[ys, xs, :3]
        # 分块最近邻调色板反解 NDVI
        fill = np.empty(len(ys), np.float32)
        for s in range(0, len(ys), 200000):
            e = min(s + 200000, len(ys))
            d = ((cols[s:e, None, :] - pal[None, :, :]) ** 2).sum(-1)
            fill[s:e] = d.argmin(1) / (nlev - 1) * 0.9
        ndvi[ys, xs] = fill
        im2, palout, validpct = b.encode(ndvi, nlev)
        im2.save(png, optimize=True, transparency=nlev)
        if os.path.getsize(png) > 2.2 * 1024 * 1024:
            nlev = 64
            im2, palout, validpct = b.encode(ndvi, nlev)
            im2.save(png, optimize=True, transparency=nlev)
            meta['nlev'] = nlev
            years[str(y)] = meta
        rgba = im2.convert('RGBA')
        rgba.resize((512, 512), Image.LANCZOS).save(
            f'{ROOT}/web/data/layer-ndvi-{y}-lo.webp', 'WEBP', quality=72, method=4)
        rgba.resize((1536, 1536), Image.LANCZOS).save(
            f'{ROOT}/web/data/layer-ndvi-{y}-mid.webp', 'WEBP', quality=82, method=4)
        td = f'{ROOT}/web/data/tiles/ndvi-{y}'
        os.makedirs(td, exist_ok=True)
        T, G = 1024, rgba.width // 1024
        for ty in range(G):
            for tx in range(G):
                rgba.crop((tx * T, ty * T, (tx + 1) * T, (ty + 1) * T)).save(
                    f'{td}/{tx}-{ty}.webp', 'WEBP', quality=60, method=4)
        print(y, 'flat replaced', nf, 'px', round(nf / valid.sum() * 100, 1), '% of land', flush=True)
    with open(f'{ROOT}/web/data/layer-ndvi-years.json', 'w') as f:
        json.dump(years, f, ensure_ascii=False, indent=1)
    print('done', flush=True)


if __name__ == '__main__':
    main()