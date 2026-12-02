# -*- coding: utf-8 -*-
"""bake_landuse.py — ESA WorldCover 10m v200 (2021) 浙江省土地利用图。
方案：Planetary Computer titiler item/bbox 接口直出 2048×2048 PNG（LA 模式，
L=类别值、A=覆盖），3×3 子 bbox 按各自相交的 3° 网格 item 取回后最近邻直贴
6144×6144 网格，不做重投影。输出调色板 PNG + 元数据 JSON。

用法: bake_landuse.py [--out DIR] [--work N]
"""
import argparse, io, json, os, time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
from PIL import Image

ROOT = '/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026'
LON0, LON1, LAT0, LAT1 = 118.0, 123.0, 27.0, 31.25
OUT = 6144
SUB = OUT // 3          # 2048
SIDE = 2048             # titiler 单图上限
API = ('https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/'
       '{minx},{miny},{maxx},{maxy}/{side}x{side}.png'
       '?collection=esa-worldcover&item={item}&assets=map')
COLL = 'esa-worldcover'

# 3° 网格：id -> (lat0, lat1, lon0, lon1)
ITEMS = {
    'ESA_WorldCover_10m_2021_v200_N27E117': (27, 30, 117, 120),
    'ESA_WorldCover_10m_2021_v200_N27E120': (27, 30, 120, 123),
    'ESA_WorldCover_10m_2021_v200_N30E117': (30, 33, 117, 120),
    'ESA_WorldCover_10m_2021_v200_N30E120': (30, 33, 120, 123),
}

# 原始类别 -> 合并类别序号
MERGE = {10: 0, 20: 0, 30: 1, 40: 2, 50: 3, 60: 4, 80: 5, 90: 6}
OTHER = 7
NODATA = 8

CLASSES = [
    {'key': 'forest',    'name': '林地',     'rgb': [58, 110, 64],   'codes': [10, 20]},
    {'key': 'grass',     'name': '草地',     'rgb': [168, 196, 120], 'codes': [30]},
    {'key': 'cropland',  'name': '耕地',     'rgb': [222, 201, 126], 'codes': [40]},
    {'key': 'built',     'name': '建设用地', 'rgb': [188, 110, 102], 'codes': [50]},
    {'key': 'bare',      'name': '裸地',     'rgb': [214, 205, 188], 'codes': [60]},
    {'key': 'water',     'name': '永久水体', 'rgb': [169, 198, 216], 'codes': [80]},
    {'key': 'wetland',   'name': '湿地',     'rgb': [126, 178, 168], 'codes': [90]},
    {'key': 'other',     'name': '其他',     'rgb': [220, 214, 200], 'codes': []},
]

SESS = requests.Session()
SESS.headers.update({'User-Agent': 'qoder-bake/1.0', 'Accept': 'image/png'})


def fetch(bbox, item, side, tries=3):
    u = API.format(minx=bbox[0], miny=bbox[1], maxx=bbox[2], maxy=bbox[3],
                   side=side, item=item)
    last = None
    for i in range(tries):
        try:
            r = SESS.get(u, timeout=120)
            if r.status_code == 200 and 'png' in (r.headers.get('content-type') or ''):
                return np.array(Image.open(io.BytesIO(r.content)).convert('LA'))
            last = f'HTTP {r.status_code} {r.text[:120]}'
        except Exception as e:
            last = repr(e)[:160]
        time.sleep(2 * (i + 1))
    raise RuntimeError(f'{item} {bbox} failed: {last}')


def sub_bboxes():
    dx = (LON1 - LON0) / 3.0
    dy = (LAT1 - LAT0) / 3.0
    for r in range(3):
        for c in range(3):
            yield r, c, (round(LON0 + c * dx, 6), round(LAT0 + r * dy, 6),
                         round(LON0 + (c + 1) * dx, 6), round(LAT0 + (r + 1) * dy, 6))


def job(args):
    r, c, bb = args
    # 行 r=0 是南端；像素行 0 在北端
    items = [k for k, (la0, la1, lo0, lo1) in ITEMS.items()
             if bb[0] < lo1 and bb[2] > lo0 and bb[1] < la1 and bb[3] > la0]
    if not items:
        raise RuntimeError(f'no item for {bb}')
    lacc = np.zeros((SIDE, SIDE), np.uint8)
    mask = np.zeros((SIDE, SIDE), bool)
    used = []
    for it in sorted(items):
        arr = fetch(bb, it, SIDE)
        L, A = arr[..., 0], arr[..., 1]
        ok = (A > 0) & (L > 0) & ~mask
        lacc[ok] = L[ok]
        mask |= ok
        used.append(it)
    return r, c, lacc, mask, used


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=f'{ROOT}/web/data')
    ap.add_argument('--work', type=int, default=4)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    t0 = time.time()

    raw = np.zeros((OUT, OUT), np.uint8)
    valid = np.zeros((OUT, OUT), bool)
    jobs = list(sub_bboxes())
    used = set()
    with ThreadPoolExecutor(max_workers=max(1, min(4, a.work))) as ex:
        for r, c, lacc, mask, its in ex.map(job, jobs):
            top = OUT - (r + 1) * SUB          # 南端块贴到下方
            sl = slice(top, top + SUB)
            raw[sl, c * SUB:(c + 1) * SUB] = lacc
            valid[sl, c * SUB:(c + 1) * SUB] = mask
            used |= set(its)
            print('block', r, c, 'valid', round(float(mask.mean()) * 100, 1), '%', flush=True)

    idx = np.full((OUT, OUT), NODATA, np.uint8)
    counts = {}
    for code, cls in MERGE.items():
        m = valid & (raw == code)
        idx[m] = cls
        counts[cls] = counts.get(cls, 0) + int(m.sum())
    m_other = valid & ~np.isin(raw, list(MERGE.keys()))
    idx[m_other] = OTHER
    counts[OTHER] = counts.get(OTHER, 0) + int(m_other.sum())

    pal = [0] * (3 * (NODATA + 1))
    for i, cdef in enumerate(CLASSES):
        pal[3 * i:3 * i + 3] = cdef['rgb']
    pal[3 * NODATA:3 * NODATA + 3] = [0, 0, 0]
    im = Image.fromarray(idx, 'P')
    im.putpalette(pal)
    png = f'{a.out}/layer-landuse.png'
    im.save(png, optimize=True, transparency=NODATA)

    total = OUT * OUT
    nvalid = int(valid.sum())
    shares = []
    for i, cdef in enumerate(CLASSES):
        n = counts.get(i, 0)
        shares.append({'key': cdef['key'], 'name': cdef['name'], 'rgb': cdef['rgb'],
                       'codes': cdef['codes'],
                       'px': n,
                       'pct_of_valid': round(n / nvalid * 100, 2) if nvalid else 0.0})
    meta = {
        'year': 2021,
        'source': 'ESA WorldCover 10m v200',
        'gsd': 10,
        'bbox': [LON0, LAT0, LON1, LAT1],
        'size': [OUT, OUT],
        'classes': shares,
        'coverage': round(nvalid / total * 100, 2),
        'items': sorted(used),
    }
    with open(f'{a.out}/layer-landuse.json', 'w') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)

    print('size', im.size, im.mode)
    for s in shares:
        print(f"  {s['name']:<6} {s['pct_of_valid']:6.2f}%  px={s['px']}")
    print('coverage', meta['coverage'], '%')
    print('bytes', os.path.getsize(png))
    print('elapsed', round(time.time() - t0, 1), 's')


if __name__ == '__main__':
    main()
