# -*- coding: utf-8 -*-
"""从磁盘上的 layer-ndvi-YYYY.png 重生成 lo/mid/tiles webp，修复透明洞变黑。
根因：titiler 烘培在内存里用 frombytes('P')+putpalette 建图，save(transparency=nlev)
只把 tRNS 写进文件、不回填 im.info，随后 convert('RGBA') 把透明索引当成不透明黑，
webp 全成 RGB。磁盘 PNG 的 tRNS 是对的，这里读回 PNG 显式套透明度再编码。
L0 降到 512（播放更轻），L1 1536，L2 1024 瓦片 q60。用法: python3 fix_ndvi_alpha.py
"""
import os
import numpy as np
from PIL import Image

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
YEARS = list(range(2018, 2027))


def load_rgba(path):
    im = Image.open(path)
    if im.mode == 'P':
        tr = im.info.get('transparency')
        rgba = im.convert('RGBA')
        if tr is not None:
            idx = np.array(im)
            a = np.array(rgba)
            a[idx == tr, 3] = 0
            rgba = Image.fromarray(a)
    else:
        rgba = im.convert('RGBA')
    a = np.array(rgba)
    black = float(((a[..., 3] == 255) & (a[..., :3].sum(-1) == 0)).mean())
    assert black < 0.001, f'{path}: still {black:.3f} opaque-black'
    return rgba


def main():
    for y in YEARS:
        png = f'{ROOT}/web/data/layer-ndvi-{y}.png'
        if not os.path.exists(png):
            print(y, 'skip (no png)', flush=True)
            continue
        rgba = load_rgba(png)
        a = np.array(rgba)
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
        print(y, 'alpha0', round(float((a[..., 3] == 0).mean()), 3), 'ok', flush=True)
    print('done', flush=True)


if __name__ == '__main__':
    main()