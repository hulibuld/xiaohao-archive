#!/usr/bin/env python3
"""重建 xiaohao-netlify.zip：walk web/，排除大 PNG 备份与 .DS_Store。
排除：.DS_Store；data/tiles/*.png；layer-ndvi*.png；layer-landuse.png。
保留：tiles/*.webp、layer-landuse.webp、brand PNG、所有 html/css/js/json。"""
import os, zipfile
ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, 'web')
OUT = os.path.join(ROOT, 'xiaohao-netlify.zip')

def excluded(rel, base):
    if base == '.DS_Store':
        return True
    parts = rel.split(os.sep)
    if 'tiles' in parts and base.endswith('.png'):
        return True
    if base.startswith('layer-ndvi') and base.endswith('.png'):
        return True
    if base == 'layer-landuse.png':
        return True
    return False

files = []
for dirpath, _, filenames in os.walk(WEB):
    for fn in filenames:
        full = os.path.join(dirpath, fn)
        rel = os.path.relpath(full, WEB)
        if excluded(rel, fn):
            continue
        files.append((full, rel))
files.sort(key=lambda x: x[1])
with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED) as z:
    for full, rel in files:
        z.write(full, rel)
big = [(rel, os.path.getsize(full)) for full, rel in files if os.path.getsize(full) > 10*1024*1024]
print('files=', len(files), 'zipBytes=', os.path.getsize(OUT), 'MB=', round(os.path.getsize(OUT)/1048576, 1))
print('over10MB=', big)
print('has landuse.webp=', any(r == 'data/layer-landuse.webp' for _, r in files))
print('has landuse.png=', any(r == 'data/layer-landuse.png' for _, r in files))
print('webp tiles=', sum(1 for _, r in files if r.startswith('data/tiles/') and r.endswith('.webp')))