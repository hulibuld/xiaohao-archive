# -*- coding: utf-8 -*-
"""bake_surround.py — 浙江周边平面示意底图。
海蓝色、邻省白色、湖泊蓝色烘成 PNG；省界与河流另存矢量 JSON（前端画黑色虚线 / 蓝色线）。
只做示意，不做 3D：前端把 PNG 贴在地形下方的一张平面上。
来源：阿里云 DataV 省界 geojson；Natural Earth 1:10m 河流 / 湖泊。
"""
import io, json, math, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUTDIR = os.path.join(ROOT, 'web', 'data')

# 与 terrain3d.js 同一套投影：x 按经度线性，z 按纬度线性并除以 cos( mid-lat )
# 范围要罩住「最远缩放 + 最低俯角 + 平移极限」的整个视野，否则平面硬边会露出来。
LON0, LON1, LAT0, LAT1 = 107.0, 134.0, 17.0, 41.0
KX = math.cos(((27.0 + 31.25) / 2) * math.pi / 180)
W = 4096
H = int(round(W * ((LAT1 - LAT0) / (LON1 - LON0)) / KX))

SEA = (169, 198, 216)
LAND = (252, 251, 248)
LAKE = (169, 198, 216)
LABEL = (138, 133, 120)

PROVS = ['320000', '340000', '360000', '350000', '310000', '330000',
         '410000', '420000', '430000', '440000', '370000']
NAMES = {'320000': '江苏省', '340000': '安徽省', '360000': '江西省',
         '350000': '福建省', '310000': '上海市', '330000': '浙江省',
         '410000': '河南省', '420000': '湖北省', '430000': '湖南省',
         '440000': '广东省', '370000': '山东省'}
ANCHOR = {'江苏省': (119.9, 32.30), '安徽省': (117.15, 31.85), '江西省': (117.05, 28.85),
          '福建省': (118.15, 26.70), '上海市': (121.55, 31.30),
          '河南省': (113.6, 34.0), '湖北省': (112.2, 31.2), '湖南省': (111.7, 27.6),
          '广东省': (113.6, 23.4), '山东省': (118.0, 36.3)}
SEA_LABEL = [('东海', (123.35, 28.80)), ('黄海', (122.30, 32.30))]


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (research bake)'})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def px(lon):
    return (lon - LON0) / (LON1 - LON0) * W


def py(lat):
    return (LAT1 - lat) / (LAT1 - LAT0) * H


def rings_of(gj):
    out = []
    for f in gj['features']:
        g = f['geometry']
        if g['type'] == 'Polygon':
            out.append(g['coordinates'][0])
        elif g['type'] == 'MultiPolygon':
            for p in g['coordinates']:
                out.append(p[0])
    return out


def dp(points, tol):
    """Douglas-Peucker，迭代版避免递归深度。"""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i0, i1 = stack.pop()
        if i1 <= i0 + 1:
            continue
        ax, ay = points[i0]
        bx, by = points[i1]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1e-12
        dmax, imax = -1.0, -1
        for i in range(i0 + 1, i1):
            cx, cy = points[i]
            d = abs(dy * (cx - ax) - dx * (cy - ay)) / norm
            if d > dmax:
                dmax, imax = d, i
        if dmax > tol:
            keep[imax] = True
            stack.append((i0, imax))
            stack.append((imax, i1))
    return [p for p, k in zip(points, keep) if k]


def clip_line(pts):
    """Liang-Barsky 逐段裁剪到 EXT，返回若干条内部折线。"""
    runs, cur = [], []
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        dx, dy = x1 - x0, y1 - y0
        t0, t1 = 0.0, 1.0
        ok = True
        for p, q in ((-dx, x0 - LON0), (dx, LON1 - x0), (-dy, y0 - LAT0), (dy, LAT1 - y0)):
            if abs(p) < 1e-12:
                if q < 0:
                    ok = False
                    break
            else:
                t = q / p
                if p < 0:
                    t0 = max(t0, t)
                else:
                    t1 = min(t1, t)
                if t0 > t1:
                    ok = False
                    break
        if not ok:
            if len(cur) > 1:
                runs.append(cur)
            cur = []
            continue
        a = (x0 + t0 * dx, y0 + t0 * dy)
        b = (x0 + t1 * dx, y0 + t1 * dy)
        if not cur:
            cur = [a]
        elif math.hypot(cur[-1][0] - a[0], cur[-1][1] - a[1]) > 1e-9:
            if len(cur) > 1:
                runs.append(cur)
            cur = [a]
        cur.append(b)
    if len(cur) > 1:
        runs.append(cur)
    return runs


def main():
    os.makedirs(OUTDIR, exist_ok=True)
    with ThreadPoolExecutor(8) as ex:
        blobs = list(ex.map(lambda a: get('https://geo.datav.aliyun.com/areas_v3/bound/%s.json' % a), PROVS))
    provs = {a: json.loads(b) for a, b in zip(PROVS, blobs)}
    print('provinces downloaded', {a: len(rings_of(g)) for a, g in provs.items()})

    img = Image.new('RGB', (W, H), SEA)
    dr = ImageDraw.Draw(img)
    for a in PROVS:
        for ring in rings_of(provs[a]):
            dr.polygon([(px(x), py(y)) for x, y in ring], fill=LAND)

    # 湖泊（Natural Earth 10m）：只填落在 EXT 里的
    try:
        lakes = None
        for url in ('https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/ne_10m_lakes.geojson',
                    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_lakes.geojson'):
            try:
                lakes = json.loads(get(url))
                break
            except Exception as e:
                print('lake source failed:', url.split('/')[2], e)
        if lakes is None:
            raise RuntimeError('no lake source reachable')
        nl = 0
        for f in lakes['features']:
            g = f['geometry']
            polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
            for p in polys:
                ring = p[0]
                xs = [c[0] for c in ring]
                ys = [c[1] for c in ring]
                if max(xs) < LON0 or min(xs) > LON1 or max(ys) < LAT0 or min(ys) > LAT1:
                    continue
                dr.polygon([(px(x), py(y)) for x, y in ring], fill=LAKE)
                nl += 1
        print('lakes drawn', nl)
    except Exception as e:
        print('lakes skipped:', e)

    font = None
    for fp in ('/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Light.ttc'):
        if os.path.exists(fp):
            font = ImageFont.truetype(fp, 36)
            break
    if font:
        for name, (lon, lat) in list(ANCHOR.items()) + SEA_LABEL:
            txt = '　'.join(name) if name in ANCHOR else '　'.join(name)
            bb = dr.textbbox((0, 0), txt, font=font)
            tw = bb[2] - bb[0]
            dr.text((px(lon) - tw / 2, py(lat)), txt, font=font, fill=LABEL)

    img.save(os.path.join(OUTDIR, 'surround.png'), optimize=True)
    print('surround.png', W, H, os.path.getsize(os.path.join(OUTDIR, 'surround.png')))

    borders = []
    for a in PROVS:
        for ring in rings_of(provs[a]):
            # 闭合环首尾同点会让 DP 的基线长度为零、整环被简成 2 点：先开环再简
            closed = ring[0] == ring[-1]
            r = dp(ring[:-1] if closed else ring, 0.006)
            if closed and len(r) > 2:
                r = r + [r[0]]
            if len(r) > 3:
                borders.append([[round(x, 4), round(y, 4)] for x, y in r])

    rivers = []
    rv = None
    for url in ('https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/ne_10m_rivers_lake_centerlines.geojson',
                'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_rivers_lake_centerlines.geojson'):
        try:
            rv = json.loads(get(url))
            print('rivers from', url.split('/')[2])
            break
        except Exception as e:
            print('river source failed:', url.split('/')[2], e)
    try:
        if rv is None:
            raise RuntimeError('no river source reachable')
        for f in rv['features']:
            pr = f.get('properties') or {}
            g = f['geometry']
            lines = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
            for ln in lines:
                xs = [c[0] for c in ln]
                ys = [c[1] for c in ln]
                if max(xs) < LON0 or min(xs) > LON1 or max(ys) < LAT0 or min(ys) > LAT1:
                    continue
                if not pr.get('name') and (pr.get('scalerank') or 9) > 6:
                    continue
                for run in clip_line(ln):
                    r = dp(run, 0.008)
                    if len(r) > 1:
                        rivers.append({'name': pr.get('name') or '',
                                       'pts': [[round(x, 4), round(y, 4)] for x, y in r]})
        print('river runs', len(rivers))
    except Exception as e:
        print('rivers skipped:', e)

    meta = {'ext': [LON0, LON1, LAT0, LAT1], 'w': W, 'h': H,
            'sources': ['阿里云 DataV 行政区划边界（省级）',
                        'Natural Earth 1:10m rivers / lakes（示意线划）']}
    with open(os.path.join(OUTDIR, 'surround-lines.json'), 'w') as f:
        json.dump({'meta': meta, 'borders': borders, 'rivers': rivers}, f, ensure_ascii=False, separators=(',', ':'))
    print('surround-lines.json', os.path.getsize(os.path.join(OUTDIR, 'surround-lines.json')))


if __name__ == '__main__':
    main()