# -*- coding: utf-8 -*-
"""merge_candidates.py — 把 sweep 产出的 candidates.json 并入 recs.json（两轨口径）。
kind=核销 → 已核销（政府公告）；kind=事件 → 待核销（有灾害/隐患记录但本站未检索到核销公告）。
只增不改：已有 181 条原样保留并补 kind=已核销；按 (src,name) 与 (county,name) 去重。
运行: python3 merge_candidates.py
"""
import json, re
from collections import defaultdict

ROOT = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026'
recs_p = f'{ROOT}/web/data/recs.json'
d = json.load(open(recs_p))
idx = json.load(open(f'{ROOT}/web/data/county-index.json'))
AD = {name: ad for ad, name in idx}
cands = json.load(open(f'{ROOT}/web/data/candidates.json'))

for r in d['recs']:
    r.setdefault('kind', '已核销')
seen_src_name = {(r['src'], r['name']) for r in d['recs']}
seen_cty_name = {(r['county'], r['name']) for r in d['recs']}
seq = defaultdict(int)
added = {'已核销': 0, '待核销': 0}
skip = []
for c in cands:
    ad = AD.get(c['county'])
    if not ad:
        skip.append((c['county'], 'no adcode'))
        continue
    if (c['src_url'], c['name']) in seen_src_name or (c['county'], c['name']) in seen_cty_name:
        skip.append((c['name'], 'dup'))
        continue
    kind = '已核销' if c['kind'] == '核销' else '待核销'
    seq[(ad, kind)] += 1
    m = re.match(r'(.+?(?:乡|镇|街道))', c.get('place') or '')
    r = {
        'id': ad + ('E' if kind == '已核销' else 'P') + '%03d' % seq[(ad, kind)],
        'code': '', 'name': c['name'], 'adcode': ad, 'county': c['county'],
        'town': m.group(1) if m else '', 'type': c.get('type') or '未写明',
        'scale': '', 'hh': '', 'pp': '', 'disposal': '',
        'issued': c.get('date') or '', 'tags': [],
        'src': c['src_url'], 'srcTitle': c['src_title'],
        'quote': c.get('quote') or '', 'kind': kind,
    }
    d['recs'].append(r)
    seen_src_name.add((r['src'], r['name']))
    seen_cty_name.add((r['county'], r['name']))
    added[kind] += 1

yes = [r for r in d['recs'] if r['kind'] == '已核销']
pend = [r for r in d['recs'] if r['kind'] == '待核销']
d['meta']['records'] = len(yes)
d['meta']['counties'] = len({r['adcode'] for r in yes})
d['meta']['pending'] = len(pend)
d['meta']['pendingCounties'] = len({r['adcode'] for r in pend})
json.dump(d, open(recs_p, 'w'), ensure_ascii=False, indent=1)
print('added', added, 'skip', len(skip))
print('total', len(d['recs']), 'yes', len(yes), 'pending', len(pend))
print('yes counties', d['meta']['counties'], 'pending counties', d['meta']['pendingCounties'])
cities = defaultdict(lambda: [0, 0])
for r in d['recs']:
    cities[r['adcode'][:4]][0 if r['kind'] == '已核销' else 1] += 1
print('by city (yes,pending)', dict(sorted(cities.items())))