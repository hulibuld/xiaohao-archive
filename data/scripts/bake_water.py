# -*- coding: utf-8 -*-
"""bake_water.py — 浙江水体掩码：3072×3072 L 模式，255=水 / 0=陆。
投影与前端县索引同一套线性映射：px=(lon-118)/5*(N-1)，py=(31.25-lat)/4.25*(N-1)。
来源：Natural Earth 1:10m ocean / lakes / rivers（jsdelivr，失败重试 3 次，缓存于 data/scripts/.cache_water）。
"""
import json, os, time, urllib.request
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUTDIR = os.path.join(ROOT, 'web', 'data')
CACHEDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.cache_water')

N = 3072
LON0, DLON = 118.0, 5.0
LAT1, DLAT = 31.25, 4.25
BASE = 'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/'


def px(lon):
    return (lon - LON0) / DLON * (N - 1)


def py(lat):
    return (LAT1 - lat) / DLAT * (N - 1)


def fetch(name):
    os.makedirs(CACHEDIR, exist_ok=True)
    cp = os.path.join(CACHEDIR, name)
    if os.path.exists(cp) and os.path.getsize(cp) > 0:
        with open(cp, 'rb') as f:
            return f.read()
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(BASE + name, headers={'User-Agent': 'Mozilla/5.0 (research bake)'})
            with urllib.request.urlopen(req, timeout=120) as r:
                blob = r.read()
            with open(cp, 'wb') as f:
                f.write(blob)
            print('downloaded', name, len(blob))
            return blob
        except Exception as e:
            last = e
            print('retry %d/3 %s: %s' % (i + 1, name, e))
            time.sleep(2)
    raise RuntimeError('download failed: %s (%s)' % (name, last))


def in_ext(ring):
    xs = [c[0] for c in ring]
    ys = [c[1] for c in ring]
    return not (max(xs) < LON0 or min(xs) > LON0 + DLON or max(ys) < LAT1 - DLAT or min(ys) > LAT1)


def draw_polys(dr, gj, fill):
    n = 0
    for f in gj['features']:
        g = f.get('geometry') or {}
        if g['type'] == 'Polygon':
            polys = [g['coordinates']]
        elif g['type'] == 'MultiPolygon':
            polys = g['coordinates']
        else:
            continue
        for p in polys:
            if not in_ext(p[0]):
                continue
            dr.polygon([(px(x), py(y)) for x, y in p[0]], fill=fill)
            for hole in p[1:]:
                dr.polygon([(px(x), py(y)) for x, y in hole], fill=0)
            n += 1
    return n


def main():
    t0 = time.time()
    ocean = json.loads(fetch('ne_10m_ocean.geojson'))
    lakes = json.loads(fetch('ne_10m_lakes.geojson'))
    rivers = json.loads(fetch('ne_10m_rivers_lake_centerlines.geojson'))

    img = Image.new('L', (N, N), 0)
    dr = ImageDraw.Draw(img)
    no = draw_polys(dr, ocean, 255)
    nl = draw_polys(dr, lakes, 255)

    nr = 0
    for f in rivers['features']:
        pr = f.get('properties') or {}
        sr = pr.get('scalerank')
        w = max(2, int((9 - sr) * 1.2)) if isinstance(sr, (int, float)) else 2
        g = f.get('geometry') or {}
        if g['type'] == 'LineString':
            lines = [g['coordinates']]
        elif g['type'] == 'MultiLineString':
            lines = g['coordinates']
        else:
            continue
        for ln in lines:
            if not in_ext(ln):
                continue
            pts = [(px(x), py(y)) for x, y in ln]
            if len(pts) > 1:
                dr.line(pts, fill=255, width=w, joint='curve')
                nr += 1
    print('drawn ocean=%d lakes=%d rivers=%d' % (no, nl, nr))

    out = os.path.join(OUTDIR, 'water-mask.png')
    img.save(out, optimize=True)

    water = img.histogram()[255]
    print('water %.2f%%' % (water / (N * N) * 100))
    checks = [('杭州湾', 121.5, 30.3, 255), ('千岛湖', 119.0, 29.6, 255),
              ('钱塘江口', 121.0, 30.2, 255), ('陆地', 119.5, 29.0, 0)]
    for name, lon, lat, want in checks:
        v = img.getpixel((int(round(px(lon))), int(round(py(lat)))))
        print('check %s (%.1f,%.1f) = %d want %d %s' % (name, lon, lat, v, want, 'OK' if v == want else 'FAIL'))
        if name == '千岛湖' and v != 255:
            print('WARN 千岛湖≠255，后续用 WorldCover 补')
    print('elapsed %.1fs bytes %d' % (time.time() - t0, os.path.getsize(out)))


if __name__ == '__main__':
    main()