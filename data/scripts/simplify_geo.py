# -*- coding: utf-8 -*-
"""simplify_geo.py — Douglas-Peucker 简化县域轮廓，控制移动端首屏体积。"""
import json, math

ROOT = '/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026'
src = json.load(open(f'{ROOT}/web/data/county.geojson'))

def perp(p, a, b):
    (x, y), (x1, y1), (x2, y2) = p, a, b
    dx, dy = x2 - x1, y2 - y1
    if dx == 0 and dy == 0:
        return math.hypot(x - x1, y - y1)
    t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))

def dp(pts, eps):
    if len(pts) < 3:
        return pts
    dmax, idx = 0.0, 0
    for i in range(1, len(pts) - 1):
        d = perp(pts[i], pts[0], pts[-1])
        if d > dmax:
            dmax, idx = d, i
    if dmax > eps:
        return dp(pts[:idx + 1], eps)[:-1] + dp(pts[idx:], eps)
    return [pts[0], pts[-1]]

def ring_area(r):
    a = 0.0
    for i in range(len(r) - 1):
        a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]
    return abs(a) / 2

EPS = 0.0032  # 约 320m
out_feats, kept_pts, orig_pts = [], 0, 0
for f in src['features']:
    g = f['geometry']
    polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    new_polys = []
    for poly in polys:
        outer = poly[0]
        orig_pts += len(outer)
        if ring_area(outer) < 0.0008:      # 丢掉 <0.08km² 的碎岛
            continue
        s = dp(outer, EPS)
        if len(s) < 4:
            s = outer[:4]
        if s[0] != s[-1]:
            s.append(s[0])
        kept_pts += len(s)
        new_polys.append([s])
    if not new_polys:
        continue
    out_feats.append({'type': 'Feature',
                      'properties': f['properties'],
                      'geometry': {'type': 'MultiPolygon', 'coordinates': new_polys}})

out = {'type': 'FeatureCollection', 'features': out_feats}
json.dump(out, open(f'{ROOT}/web/data/county.min.geojson', 'w'), ensure_ascii=False, separators=(',', ':'))
import os
print('features', len(out_feats), '| points', orig_pts, '->', kept_pts)
print('size', os.path.getsize(f'{ROOT}/web/data/county.min.geojson'))
