# -*- coding: utf-8 -*-
"""fuse_local.py — 消除子块（经度/纬度）条带色差的全局无缝融合。
条带根因：3×3 子块各自独立 MVC，块间底色（低频）不一致。
解法：底色改用全球连续的同年 MODIS 250m NDVI；Sentinel MVC 只贡献
「减去大核局部均值」后的高频纹理（局部零均值、不携带块间偏移），
叠加到 MODIS 底色上 → 区域色调连续、细节保留、无经度条带。
用法: python3 fuse_local.py [--years 2018,...]
"""
import argparse
import json
import os
import numpy as np
from PIL import Image
import importlib.util

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
spec = importlib.util.spec_from_file_location('d', f'{ROOT}/data/scripts/depatch_local.py')
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
b = d.b


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--years', default=','.join(str(y) for y in range(2018, 2027)))
    ap.add_argument('--kernel', type=int, default=257)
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
        S = np.where(valid, idx.astype(np.float32) / (nlev - 1) * 0.9, 0.0)
        mf = d.modis_field(y)
        if mf is None:
            print(y, 'no MODIS', flush=True)
            continue
        pal = np.array([b.ramp_color(i / (nlev - 1), nlev) for i in range(nlev)], np.float32)
        ys, xs = np.nonzero(valid)
        M = np.zeros_like(S)
        cols = mf[ys, xs, :3]
        flat = np.empty(len(ys), np.float32)
        for s in range(0, len(ys), 200000):
            e = min(s + 200000, len(ys))
            dist = ((cols[s:e, None, :] - pal[None, :, :]) ** 2).sum(-1)
            flat[s:e] = dist.argmin(1) / (nlev - 1) * 0.9
        M[ys, xs] = flat
        # 平滑 MODIS 底色，去掉最近邻色阶的等值线
        cnt = np.maximum(d.box_sum(valid.astype(np.float32), 9), 1)
        M = d.box_sum(M * valid, 9) / cnt
        # Sentinel 高频纹理 = S - 大核局部均值（局部零均值，不携带子块偏移）
        cntK = np.maximum(d.box_sum(valid.astype(np.float32), a.kernel), 1)
        blurS = d.box_sum(S * valid, a.kernel) / cntK
        H = np.where(valid, S - blurS, 0.0)
        final = np.clip(M + H, 0, 0.9)
        final = np.where(valid, final, np.nan)
        im2, palout, vp = b.encode(final, nlev)
        im2.save(png, optimize=True, transparency=nlev)
        if os.path.getsize(png) > 2.2 * 1024 * 1024:
            nlev = 64
            im2, palout, vp = b.encode(final, nlev)
            im2.save(png, optimize=True, transparency=nlev)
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
        print(y, 'fused seamless, land', round(float(valid.mean()) * 100, 1), '%', flush=True)
    print('done', flush=True)


if __name__ == '__main__':
    main()