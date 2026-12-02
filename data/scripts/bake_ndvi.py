# -*- coding: utf-8 -*-
"""bake_ndvi.py — 从 NASA GIBS 抓 MODIS_Terra_L3_NDVI_16Day（MOD13Q1，250 m）瓦片，
为 2018–2026 每年各烘一张浙江 bbox 的 1536×1536 植被色图（生长季 7 月底合成）。
GIBS 的 8Day 层只保留近一年多归档，16Day 层自 2000 年全归档，故用 16Day。
输出 web/data/layer-ndvi-YYYY.png（RGBA，无观测 alpha=0）+ layer-ndvi.png（最新年兜底）
+ layer-ndvi-years.json（每年实际取到的合成日期，供图例注明）。
与 terrain3d.js 的 TC=1536 对齐；双线性重采样、不做颜色量化。
"""
import io, json, math, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
LON0, LON1, LAT0, LAT1 = 118.0, 123.0, 27.0, 31.25
OUT = 1536
Z = 9
YEARS = list(range(2018, 2027))
# MOD13Q1 的 16 天合成期从 1 月 1 日起每 16 天一期；闰年 3 月后日期偏移一天，
# 所以同一物候期在不同年份可能落在 7-28 或 7-27，逐个候选探到有效瓦片为止。
CANDIDATES = ['07-28', '07-27', '07-12', '07-11', '08-05', '08-04']
BASE = ('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/'
        'MODIS_Terra_L3_NDVI_16Day/default/{date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png')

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
        im = Image.open(io.BytesIO(buf)).convert('RGBA')
        return (tx, ty, im)
    except Exception:
        return (tx, ty, None)

def probe(date):
    cx = int(merc_x(120.5)); cy = int(merc_y(29.125))
    _, _, im = fetch_tile((date, cx, cy))
    if im is None:
        return False
    a = np.asarray(im)[:, :, 3]
    return int((a > 0).sum()) > a.size * 0.2

def pick_date(year):
    for md in CANDIDATES:
        d = f'{year}-{md}'
        if probe(d):
            return d
    return None

# 目标经纬网格 -> mosaic 像素坐标（Mercator y 非线性，逐纬度换算）
xs = np.linspace(x0f, x1f, OUT, endpoint=False) + (x1f - x0f) / (2 * OUT)
lats = np.linspace(LAT1, LAT0, OUT, endpoint=False) + (LAT0 - LAT1) / (2 * OUT)
ys = np.array([merc_y(la) for la in lats])
px = (xs - tx0) * 256
py = (ys - ty0) * 256
x0 = np.clip(np.floor(px).astype(np.int32), 0, W - 2)
y0 = np.clip(np.floor(py).astype(np.int32), 0, H - 2)
fx = np.clip(px - x0, 0, 1)[None, :, None]
fy = np.clip(py - y0, 0, 1)[:, None, None]

def bilinear(arr):
    a = arr.astype(np.float32)
    top = a[np.ix_(y0, x0)] * (1 - fx) + a[np.ix_(y0, x0 + 1)] * fx
    bot = a[np.ix_(y0 + 1, x0)] * (1 - fx) + a[np.ix_(y0 + 1, x0 + 1)] * fx
    out = top * (1 - fy) + bot * fy
    out = np.clip(out + 0.5, 0, 255).astype(np.uint8)
    out[out[:, :, 3] < 8] = 0
    return out

dates = {}
for year in YEARS:
    date = pick_date(year)
    if not date:
        print(year, 'NO VALID COMPOSITE, skip')
        continue
    jobs = [(date, tx, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]
    mosaic = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    got = 0
    with ThreadPoolExecutor(max_workers=12) as ex:
        for tx, ty, im in ex.map(fetch_tile, jobs):
            if im is not None:
                mosaic.paste(im, ((tx - tx0) * 256, (ty - ty0) * 256))
                got += 1
    arr = np.asarray(mosaic, dtype=np.uint8)
    out = bilinear(arr)
    valid = round(float((out[:, :, 3] > 0).mean()) * 100, 1)
    path = f'{ROOT}/web/data/layer-ndvi-{year}.png'
    Image.fromarray(out, 'RGBA').save(path, optimize=True)
    dates[str(year)] = date
    print(year, date, 'tiles', got, '/', len(jobs), 'valid', valid, '%',
          os.path.getsize(path), 'bytes')

with open(f'{ROOT}/web/data/layer-ndvi-years.json', 'w') as f:
    json.dump(dates, f, ensure_ascii=False, indent=1)
if '2026' in dates:
    import shutil
    shutil.copyfile(f'{ROOT}/web/data/layer-ndvi-2026.png', f'{ROOT}/web/data/layer-ndvi.png')
print('done', dates)