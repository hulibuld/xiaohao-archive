# -*- coding: utf-8 -*-
"""build_recs.py — delisted-rows2.csv -> web/data/recs.json（含成因标签）"""
import csv, json, glob, os, re, collections

ROOT = '/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026'
rows = list(csv.DictReader(open(f'{ROOT}/data/out/delisted-rows2.csv', encoding='utf-8-sig')))

pages = {}
for f in glob.glob(f'{ROOT}/data/raw/*.json'):
    if not re.fullmatch(r'[0-9a-f]{16}\.json', os.path.basename(f)):
        continue
    d = json.load(open(f))
    pages[d.get('url')] = d

geo = json.load(open(f'{ROOT}/web/data/county.geojson'))
NAME = {str(f['properties']['adcode']): f['properties']['name'] for f in geo['features']}

def _centroid(geom):
    """取面积最大的外环，求环上点的均值（够用于标签定位）。"""
    if not geom:
        return None
    polys = geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]
    best, best_area = None, -1
    for poly in polys:
        ring = poly[0]
        a = 0.0
        for i in range(len(ring) - 1):
            x1, y1 = ring[i]; x2, y2 = ring[i + 1]
            a += x1 * y2 - x2 * y1
        a = abs(a) / 2
        if a > best_area:
            best_area, best = a, ring
    if not best:
        return None
    sx = sum(pt[0] for pt in best) / len(best)
    sy = sum(pt[1] for pt in best) / len(best)
    return [round(sx, 4), round(sy, 4)]

CENTER = {str(f['properties']['adcode']): _centroid(f.get('geometry')) for f in geo['features']}

TYPE_MAP = {'01': '滑坡', '02': '崩塌', '03': '泥石流', '04': '地面塌陷'}

def htype(r):
    nm = r['name'] or ''
    for k in ['滑坡', '崩塌', '泥石流', '塌陷']:
        if k in nm:
            return k
    return TYPE_MAP.get((r['code'] or '')[6:8], '其他')

HUMAN = [('屋后', 0.92, '名称标明隐患体位于民房后侧边坡'),
         ('房后', 0.92, '名称标明隐患体位于民房后侧边坡'),
         ('屋侧', 0.86, '名称标明隐患体位于民房侧边'),
         ('房侧', 0.86, '名称标明隐患体位于民房侧边'),
         ('屋前', 0.84, '名称标明隐患体位于民房前侧'),
         ('房前', 0.84, '名称标明隐患体位于民房前侧'),
         ('切坡', 0.90, '名称或公告明写"切坡"'),
         ('削坡', 0.88, '名称或公告明写"削坡"'),
         ('开挖', 0.86, '名称或公告明写"开挖"'),
         ('边坡', 0.74, '隐患体为人工边坡'),
         ('采空', 0.92, '名称或公告明写"采空"'),
         ('矿区', 0.80, '隐患点位于矿区'),
         ('矿山', 0.80, '隐患点位于矿山'),
         ('采石', 0.80, '隐患点位于采石场'),
         ('公路', 0.70, '隐患点位于公路沿线'),
         ('道路', 0.70, '隐患点位于道路沿线'),
         ('村道', 0.68, '隐患点位于村道沿线'),
         ('厂房', 0.58, '隐患点威胁工业设施'),
         ('学校', 0.58, '隐患点威胁公共设施'),
         ('安置', 0.58, '隐患点威胁安置点')]
RAIN = [('台风', 0.80, '公告正文提及台风'),
        ('暴雨', 0.80, '公告正文提及暴雨'),
        ('强降雨', 0.78, '公告正文提及强降雨'),
        ('梅雨', 0.76, '公告正文提及梅雨'),
        ('降雨', 0.56, '公告正文提及降雨'),
        ('汛期', 0.34, '公告正文提及汛期')]
GEO = [('岩溶', 0.88, '名称或公告明写岩溶'),
       ('溶洞', 0.84, '公告提及溶洞'),
       ('采空', 0.90, '名称或公告明写采空区'),
       ('断裂', 0.62, '公告提及断裂构造'),
       ('风化', 0.48, '公告提及风化层'),
       ('玄武岩', 0.50, '公告提及玄武岩台地'),
       ('凝灰岩', 0.50, '公告提及凝灰岩'),
       ('泥岩', 0.50, '公告提及泥岩'),
       ('土层', 0.42, '公告提及土层结构'),
       ('松散', 0.46, '公告提及松散堆积体')]

FNAME = {'屋后': '人类活动·屋后切坡', '房后': '人类活动·屋后切坡', '屋侧': '人类活动·切坡建房',
         '房侧': '人类活动·切坡建房', '屋前': '人类活动·房前边坡', '房前': '人类活动·房前边坡',
         '切坡': '人类活动·切坡', '削坡': '人类活动·削坡', '开挖': '人类活动·开挖',
         '边坡': '人类活动·人工边坡', '采空': '人类活动·采空塌陷', '矿区': '人类活动·矿区',
         '矿山': '人类活动·矿山', '采石': '人类活动·采石场', '公路': '人类活动·公路切坡',
         '道路': '人类活动·道路切坡', '村道': '人类活动·道路切坡', '厂房': '人类活动·工业设施',
         '学校': '人类活动·公共设施', '安置': '人类活动·安置点',
         '台风': '降雨·台风', '暴雨': '降雨·暴雨', '强降雨': '降雨·强降雨',
         '梅雨': '降雨·梅雨', '降雨': '降雨·降雨', '汛期': '降雨·汛期',
         '岩溶': '地质条件·岩溶', '溶洞': '地质条件·岩溶', '断裂': '地质条件·断裂带',
         '风化': '地质条件·风化层', '玄武岩': '地质条件·玄武岩台地',
         '凝灰岩': '地质条件·凝灰岩', '泥岩': '地质条件·泥岩',
         '土层': '地质条件·土层结构', '松散': '地质条件·松散堆积体'}

def collect(r):
    text = (pages.get(r['src_url'], {}) or {}).get('text') or ''
    nm = r['name'] or ''
    out = {}
    def put(factor, w, why):
        if factor not in out or w > out[factor][0]:
            out[factor] = (w, why)
    for kw, w, why in HUMAN:
        if kw in nm:
            put(FNAME[kw], w, why)
    for kw, w, why in RAIN:
        if kw in text:
            put(FNAME[kw], w, why)
    for kw, w, why in GEO:
        if kw in nm or kw in text:
            put(FNAME[kw], w, why)
    if '采空' in nm:
        out['人类活动·采空塌陷'] = (0.92, '名称明写采空')
    return out

TAGC = ['#c0392b', '#2c6fa8', '#2f7d4f']

# 脏行清洗：表尾/处置结果被误读成名称、纯街镇名、纯数字
JUNK = {'打印本页', '关闭本页', '打印', '关闭', '打印本页】【关闭本页',
        '已避让搬迁', '已工程治理', '已核销', '合计', '小计', '总计'}
STREET = re.compile(r'^[\u4e00-\u9fa5]{2,6}(街道|镇|乡)$')
def bad_name(nm):
    if not nm or len(nm) < 4: return True
    n = nm.strip()
    if n in JUNK: return True
    if re.fullmatch(r'[\d\.\-\s]+', n): return True
    if STREET.match(n): return True
    if '打印' in n or '关闭' in n: return True
    return False

recs = []
for r in rows:
    nm = (r['name'] or '').strip()
    if bad_name(nm):
        continue
    ad = r['adcode']
    if ad not in NAME:
        continue
    tags = []
    for factor, (w, why) in sorted(collect(r).items(), key=lambda x: -x[1][0]):
        tags.append({'factor': factor, 'w': round(w, 2), 'why': why})
    for i, t in enumerate(tags[:3]):
        t['rank'] = i + 1
        t['color'] = TAGC[i]
    recs.append({
        'id': r['code'] or (ad + '-' + str(len(recs))),
        'code': r['code'], 'name': nm, 'adcode': ad, 'county': NAME[ad],
        'town': r['town'], 'type': htype(r),
        'scale': r['scale'], 'hh': r['threat_hh'], 'pp': r['threat_pp'],
        'disposal': r['condition'], 'issued': r['issued'],
        'tags': tags, 'src': r['src_url'], 'srcTitle': r['src_title'],
    })

co = collections.Counter(x['adcode'] for x in recs)
counties = []
for ad, n in co.items():
    sub = [x for x in recs if x['adcode'] == ad]
    counties.append({'adcode': ad, 'name': NAME[ad], 'n': n,
                     'pp': sum(int(x['pp']) for x in sub if x['pp'].isdigit()),
                     'tagged': sum(1 for x in sub if x['tags'])})
counties.sort(key=lambda x: -x['n'])

payload = {'meta': {'built': '2026-11-16', 'records': len(recs), 'counties': len(counties),
                    'tagged': sum(1 for x in recs if x['tags']),
                    'dated': sum(1 for x in recs if x['issued']),
                    'disposal': sum(1 for x in recs if x['disposal']),
                    'pp': sum(1 for x in recs if x['pp'].isdigit()),
                    'source': '浙江省各县(市、区)人民政府地质灾害隐患点核销/销号公告'},
           'counties': counties, 'recs': recs}
json.dump(payload, open(f'{ROOT}/web/data/recs.json', 'w'), ensure_ascii=False)

print('recs', len(recs), '| counties', len(counties))
print('tagged', payload['meta']['tagged'], '| dated', payload['meta']['dated'],
      '| disposal', payload['meta']['disposal'], '| pp', payload['meta']['pp'])
print('tags>=2', sum(1 for x in recs if len(x['tags']) >= 2), '>=3', sum(1 for x in recs if len(x['tags']) >= 3))
print('type', dict(collections.Counter(x['type'] for x in recs)))
print('size', os.path.getsize(f'{ROOT}/web/data/recs.json'))
print('top', [(c['name'], c['n']) for c in counties[:8]])