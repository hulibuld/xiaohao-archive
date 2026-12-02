# -*- coding: utf-8 -*-
"""bake_ndvi_titiler.py — Sentinel-2 L2A 10m NDVI，经 Planetary Computer titiler 服务端渲染。
单图封顶 2048²，故浙江 bbox 切 3×3 子块拼 6144²。每子块按云量排序取 ≤3 景补洞
（cover>0.985 停），SCL 云掩膜 {0,1,3,8,9,10}，水体 NDVI<0 留灰。
不用 titiler expression：2018 重处理景上 expression 一律 400，而单波段请求全场景稳定，
故 B04/B08/SCL 各取一张 tif（uint16/uint16/uint8），NDVI 用 numpy 本地算。
容量约束：单年 PNG ≤2.2MB、九年合计 10–20MB；超则降色阶 96→64，不降分辨率。
输出 layer-ndvi-YYYY.png + layer-ndvi.png(2026) + layer-ndvi-years.json。
用法: /tmp/cajenv/bin/python bake_ndvi_titiler.py [--years 2018,...,2026] [--workers 3]
"""
import argparse, io, json, os, time
import numpy as np
import rasterio
from PIL import Image
from concurrent.futures import ThreadPoolExecutor
import urllib.request

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
LON0, LON1, LAT0, LAT1 = 118.0, 123.0, 27.0, 31.25
OUT = 6144
SUB = 3
BLK = OUT // SUB
BLK_R = 1024   # 子块渲染分辨率：低分辨率换更多景，MVC 补满云洞消除斑块
UP = BLK // BLK_R
STAC = 'https://planetarycomputer.microsoft.com/api/stac/v1/search'
TIT = 'https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/'
CLOUD_MASK = {0, 1, 3, 8, 9, 10}
RAMP = [(0.0, (239, 230, 212)), (1 / 3, (207, 217, 168)),
        (2 / 3, (121, 163, 92)), (1.0, (47, 107, 58))]


def ramp_color(t, nlev):
    for i in range(1, len(RAMP)):
        if t <= RAMP[i][0]:
            t0, c0 = RAMP[i - 1]
            t1, c1 = RAMP[i]
            f = (t - t0) / (t1 - t0)
            return tuple(int(round(c0[k] + (c1[k] - c0[k]) * f)) for k in range(3))
    return RAMP[-1][1]


def post(url, body, timeout=90):
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json',
                                          'User-Agent': 'curl/8.7.1'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def get(url, timeout=180):
    last = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'curl/8.7.1'})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:
            last = e
            time.sleep(5 * (attempt + 1))
    raise last


def stac_scenes(year):
    import datetime
    wins = []
    d0 = datetime.date(year, 5, 15)
    d1 = datetime.date(year, 10, 15)
    while d0 < d1:
        d2 = min(d0 + datetime.timedelta(days=10), d1)
        wins.append((d0.isoformat(), d2.isoformat()))
        d0 = d2
    feats = {}
    for a, b in wins:
        body = {'collections': ['sentinel-2-l2a'],
                'bbox': [LON0, LAT0, LON1, LAT1],
                'datetime': f'{a}T00:00:00Z/{b}T23:59:59Z',
                'query': {'eo:cloud_cover': {'lt': 80}}, 'limit': 100}
        d = None
        for attempt in range(3):
            try:
                d = post(STAC, body)
                break
            except Exception:
                time.sleep(2 * (attempt + 1))
        if not d:
            continue
        for f in d.get('features', []):
            feats[f['id']] = f
    tiles = {}
    for f in feats.values():
        a = f['assets']
        if not all(k in a for k in ('B04', 'B08', 'SCL')):
            continue
        tile = f['properties'].get('s2:mgrs_tile') or f['id'].split('_')[4][1:]
        bb = f.get('bbox') or [LON0, LAT0, LON1, LAT1]
        tiles.setdefault(tile, []).append({
            'id': f['id'], 'date': f['properties']['datetime'][:10],
            'cloud': f['properties'].get('eo:cloud_cover', 100), 'bbox': bb})
    for t in tiles:
        tiles[t].sort(key=lambda s: s['cloud'])
    return tiles


def subboxes():
    for ry in range(SUB):
        for rx in range(SUB):
            yield (rx, ry,
                   LON0 + (LON1 - LON0) * rx / SUB, LAT0 + (LAT1 - LAT0) * ry / SUB,
                   LON0 + (LON1 - LON0) * (rx + 1) / SUB, LAT0 + (LAT1 - LAT0) * (ry + 1) / SUB)


def render_asset(scene, sb, asset):
    _, _, x0, y0, x1, y1 = sb
    url = (TIT + f'{x0},{y0},{x1},{y1}/{BLK_R}x{BLK_R}.tif?collection=sentinel-2-l2a&item='
           + scene['id'] + '&assets=' + asset)
    with rasterio.open(io.BytesIO(get(url))) as ds:
        return ds.read(1)


def gapfill(acc):
    # 持续云遮像素（所有景都云）MVC 也补不上，会露灰斑。
    # 多尺度插补：nan-mean 逐层下采样到无洞，再逐层回填细层洞位，
    # 大洞用区域均值、小洞用邻域均值，是合成产品的常规缺口填补。
    # 海像素虽也被填，但渲染端由县界/水体掩膜接管，不会画成植被。
    levels = [acc]
    cur = acc
    while np.isnan(cur).any() and cur.shape[0] > 8:
        h, w = cur.shape
        c = cur[:h // 2 * 2, :w // 2 * 2].reshape(h // 2, 2, w // 2, 2)
        with np.errstate(invalid='ignore'):
            m = np.nanmean(c, axis=(1, 3))
        levels.append(m)
        cur = m
    if np.isnan(cur).any():
        cur = np.where(np.isnan(cur), np.nanmean(acc), cur)
    for i in range(len(levels) - 2, -1, -1):
        fine = levels[i]
        up = np.repeat(np.repeat(cur, 2, axis=0), 2, axis=1)[:fine.shape[0], :fine.shape[1]]
        cur = np.where(np.isnan(fine), up, fine)
        levels[i] = cur
    return cur


def bake_block(args):
    sb, scenes = args
    rx, ry = sb[0], sb[1]
    acc = np.full((BLK_R, BLK_R), np.nan, np.float32)
    picked = []
    # 最大值合成（MVC）：云在不同日期盖住不同像素，逐像素取各景清晰观测的最大 NDVI。
    # 低分辨率（1024²）＋多景（24）让几乎每像素都有真实观测，避免整块云洞被均值填平出斑块。
    for sc in scenes[:24]:
        try:
            with ThreadPoolExecutor(max_workers=3) as ex:
                red, nir, scl = list(ex.map(lambda a: render_asset(sc, sb, a), ('B04', 'B08', 'SCL')))
        except Exception as e:
            print('ERR', sc['id'], repr(e)[:100], flush=True)
            continue
        r = red.astype(np.float32)
        n = nir.astype(np.float32)
        den = r + n
        ndvi = np.where(den > 0, (n - r) / np.maximum(den, 1), -1.0)
        good = (red > 0) & (nir > 0) & ~np.isin(scl, list(CLOUD_MASK)) & (ndvi >= 0)
        take = good & (np.isnan(acc) | (ndvi > acc))
        acc[take] = ndvi[take]
        if take.any():
            picked.append(sc)
        if float((~np.isnan(acc)).mean()) > 0.995:
            break
    acc = gapfill(acc)
    acc = np.repeat(np.repeat(acc, UP, axis=0), UP, axis=1)
    cover = round(float((~np.isnan(acc)).mean()), 3)
    print('BLK', rx, ry, 'cover', cover, 'scenes', len(picked), flush=True)
    return rx, ry, acc, picked


def encode(mosaic, nlev):
    valid = ~np.isnan(mosaic)
    t = np.clip(np.nan_to_num(mosaic) / 0.9, 0, 1)
    idx = np.clip((t * (nlev - 1)).astype(np.int32), 0, nlev - 1)
    idx[~valid] = nlev
    pal = [ramp_color(i / (nlev - 1), nlev) for i in range(nlev)] + [(0, 0, 0)]
    im = Image.frombytes('P', (mosaic.shape[1], mosaic.shape[0]), idx.astype(np.uint8).tobytes())
    im.putpalette([c for rgb in pal for c in rgb])
    return im, pal, round(float(valid.mean()) * 100, 1)


def bake_year(year, workers):
    tiles = stac_scenes(year)
    if not tiles:
        print(year, 'NO SCENES', flush=True)
        return None
    allsc = [s for v in tiles.values() for s in v]
    jobs = []
    for sb in subboxes():
        # 边缘碎景（bbox 只擦到子块一角）会浪费景配额：按相交面积过滤
        area = (sb[4] - sb[2]) * (sb[5] - sb[3])
        def ov(s):
            ix = max(0.0, min(s['bbox'][2], sb[4]) - max(s['bbox'][0], sb[2]))
            iy = max(0.0, min(s['bbox'][3], sb[5]) - max(s['bbox'][1], sb[3]))
            return ix * iy
        inter = [s for s in allsc if ov(s) > 0.15 * area]
        inter.sort(key=lambda s: s['cloud'])
        jobs.append((sb, inter))
    mosaic = np.full((OUT, OUT), np.nan, np.float32)
    used = []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for rx, ry, acc, picked in ex.map(bake_block, jobs):
            mosaic[ry * BLK:(ry + 1) * BLK, rx * BLK:(rx + 1) * BLK] = acc
            used += picked
    cover = float((~np.isnan(mosaic)).mean())
    if not used or cover < 0.35:
        # 空图/残图绝不覆盖上一版可用图（曾把全透明 2018 写上去导致站点缺图）。
        # 阈值 0.35：bbox 约四成是海（海永远无 NDVI），陆地满覆盖也只 ~0.6，
        # 用 0.5 会把所有多云年份误判为残图。
        print(year, 'LOW COVER', round(cover, 3), '— keep previous png', flush=True)
        return None
    nlev = 96
    im, pal, valid = encode(mosaic, nlev)
    path = f'{ROOT}/web/data/layer-ndvi-{year}.png'
    im.save(path, optimize=True, transparency=nlev)
    if os.path.getsize(path) > 2.2 * 1024 * 1024:
        nlev = 64
        im, pal, valid = encode(mosaic, nlev)
        im.save(path, optimize=True, transparency=nlev)
    # LOD 金字塔：L0 512 webp（播放）/ L1 1536 webp（省图静止）/ L2 6×6 1024 瓦片（县页按需）
    # save(transparency=) 只把 tRNS 写进文件、不回填 im.info；不显式补上，
    # convert('RGBA') 会把透明索引当成不透明黑，webp 整片黑块。
    im.info['transparency'] = nlev
    rgba = im.convert('RGBA')
    rgba.resize((512, 512), Image.LANCZOS).save(
        f'{ROOT}/web/data/layer-ndvi-{year}-lo.webp', 'WEBP', quality=72, method=4)
    rgba.resize((1536, 1536), Image.LANCZOS).save(
        f'{ROOT}/web/data/layer-ndvi-{year}-mid.webp', 'WEBP', quality=82, method=4)
    td = f'{ROOT}/web/data/tiles/ndvi-{year}'
    os.makedirs(td, exist_ok=True)
    T, G = 1024, OUT // 1024
    for ty in range(G):
        for tx in range(G):
            rgba.crop((tx * T, ty * T, (tx + 1) * T, (ty + 1) * T)).save(
                f'{td}/{tx}-{ty}.webp', 'WEBP', quality=60, method=4)
    with open(f'{ROOT}/web/data/ndvi-tiles-{year}.json', 'w') as f:
        json.dump({'tile': T, 'grid': G}, f)
    dates = sorted(s['date'] for s in used)
    meta = {'from': dates[0], 'to': dates[-1],
            'tiles': len({s['id'].split('_')[4] for s in used}), 'scenes': len(used),
            'gsd': 10, 'source': 'Sentinel-2 L2A', 'nlev': nlev}
    mean = float(np.nanmean(mosaic))
    return meta, valid, os.path.getsize(path), mean


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--years', default=','.join(str(y) for y in range(2018, 2027)))
    ap.add_argument('--workers', type=int, default=3)
    a = ap.parse_args()
    dates, total, means = {}, 0, {}
    for year in [int(y) for y in a.years.split(',')]:
        t0 = time.time()
        res = bake_year(year, a.workers)
        if res is None:
            continue
        meta, valid, size, mean = res
        dates[str(year)] = meta
        total += size
        means[year] = mean
        print(year, meta, 'valid', valid, '%', size, 'bytes', 'mean', round(mean, 3),
              round(time.time() - t0, 1), 's', flush=True)
    # 合并而非覆盖：某年失败时保留旧年份条目，绝不清空整张 years.json
    ypath = f'{ROOT}/web/data/layer-ndvi-years.json'
    try:
        with open(ypath) as f:
            prev = json.load(f)
    except Exception:
        prev = {}
    prev.update(dates)
    with open(ypath, 'w') as f:
        json.dump(prev, f, ensure_ascii=False, indent=1)
    if '2026' in dates:
        import shutil
        shutil.copyfile(f'{ROOT}/web/data/layer-ndvi-2026.png', f'{ROOT}/web/data/layer-ndvi.png')
    odd = [m for y, m in means.items() if y % 2 == 1]
    even = [m for y, m in means.items() if y % 2 == 0]
    print('TOTAL', total, 'bytes', 'odd-mean', round(sum(odd) / len(odd), 3) if odd else None,
          'even-mean', round(sum(even) / len(even), 3) if even else None, flush=True)
    print('done', flush=True)


if __name__ == '__main__':
    main()