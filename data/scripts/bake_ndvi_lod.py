# -*- coding: utf-8 -*-
"""bake_ndvi_lod.py — 为现有 layer-ndvi-YYYY.png 烘三级金字塔：
L0 = 768² webp（播放/拖杆，九年全预载约 1.6MB）；L1 = 1536² webp（静止省图）；
L2 = 6×6 1024² 瓦片（县页只取视野内几块，避免拉 3MB+ 整图）。
对任何源（MODIS / Sentinel）的 6144 png 都适用；Sentinel 年份另由 titiler 脚本产出同规格瓦片。
运行: python3 bake_ndvi_lod.py
"""
import json
import os
from PIL import Image

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
LO, MID = 512, 1536
total = 0
for y in range(2018, 2027):
    src = f'{ROOT}/web/data/layer-ndvi-{y}.png'
    if not os.path.exists(src):
        print(y, 'missing src')
        continue
    im = Image.open(src)
    rgba = im.convert('RGBA')
    if im.mode == 'P' and im.info.get('transparency') is not None:
        import numpy as np
        idx = np.array(im)
        a = np.array(rgba)
        a[idx == im.info['transparency'], 3] = 0
        rgba = Image.fromarray(a)
    for size, tag in ((LO, 'lo'), (MID, 'mid')):
        r = rgba.resize((size, size), Image.LANCZOS) if rgba.width != size else rgba
        out = f'{ROOT}/web/data/layer-ndvi-{y}-{tag}.webp'
        r.save(out, 'WEBP', quality=72 if tag == 'lo' else 82, method=4)
        n = os.path.getsize(out)
        total += n
        print(y, tag, size, n, 'bytes')
    # L2 只对高分辨率源（Sentinel 6144）有意义：MODIS 1536 的整图 mid webp 已含全部细节，
    # 再切 RGBA 瓦片反而比整张 mid 更重，故跳过；县页直接用 L1。
    if im.width <= MID:
        continue
    T = 1024
    G = im.width // T
    tr = im.info.get('transparency')
    td = f'{ROOT}/web/data/tiles/ndvi-{y}'
    os.makedirs(td, exist_ok=True)
    tbytes = 0
    for ty in range(G):
        for tx in range(G):
            tile = rgba.crop((tx * T, ty * T, (tx + 1) * T, (ty + 1) * T))
            tp = f'{td}/{tx}-{ty}.webp'
            tile.save(tp, 'WEBP', quality=60, method=4)
            tbytes += os.path.getsize(tp)
    with open(f'{ROOT}/web/data/ndvi-tiles-{y}.json', 'w') as f:
        json.dump({'tile': T, 'grid': G}, f)
    total += tbytes
    print(y, 'tiles', G, 'x', G, tbytes, 'bytes')
print('TOTAL', total, 'bytes')