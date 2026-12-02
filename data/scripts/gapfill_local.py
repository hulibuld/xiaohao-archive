# -*- coding: utf-8 -*-
"""本地补洞：不重下载，直接对现有 Sentinel layer-ndvi-YYYY.png 的调色板索引
反解 NDVI，多尺度邻域插补填满云洞，再重编码 png + lo/mid/tiles webp。
用于消除图面灰斑（持续云遮无观测像素）。MODIS 年（RGBA）本就完整，跳过。
用法: python3 gapfill_local.py
"""
import json
import os
import numpy as np
from PIL import Image

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
import importlib.util
spec = importlib.util.spec_from_file_location('b', f'{ROOT}/data/scripts/bake_ndvi_titiler.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


def gapfill(acc):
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


def main():
    with open(f'{ROOT}/web/data/layer-ndvi-years.json') as f:
        years = json.load(f)
    for y in range(2018, 2027):
        meta = years.get(str(y))
        if not isinstance(meta, dict):
            print(y, 'skip (MODIS/str meta)', flush=True)
            continue
        png = f'{ROOT}/web/data/layer-ndvi-{y}.png'
        im = Image.open(png)
        if im.mode != 'P':
            print(y, 'skip (not P)', flush=True)
            continue
        nlev = meta.get('nlev', 96)
        idx = np.array(im)
        ndvi = np.where(idx < nlev, idx.astype(np.float32) / (nlev - 1) * 0.9, np.nan)
        before = float(np.isnan(ndvi).mean())
        ndvi = gapfill(ndvi)
        after = float(np.isnan(ndvi).mean())
        im2, pal, valid = b.encode(ndvi, nlev)
        im2.save(png, optimize=True, transparency=nlev)
        if os.path.getsize(png) > 2.2 * 1024 * 1024:
            nlev = 64
            im2, pal, valid = b.encode(ndvi, nlev)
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
        print(y, 'holes', round(before, 3), '->', round(after, 3), 'nlev', nlev, flush=True)
    with open(f'{ROOT}/web/data/layer-ndvi-years.json', 'w') as f:
        json.dump(years, f, ensure_ascii=False, indent=1)
    print('done', flush=True)


if __name__ == '__main__':
    main()