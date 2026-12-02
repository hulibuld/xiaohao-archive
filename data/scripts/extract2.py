# -*- coding: utf-8 -*-
"""extract2.py — 从 raw/*.json 的 tables 重新抽清单行。
修复点：两行表头、合并单元格向上继承、无编号公告兜底、旧区划码重映射。
输出 out/delisted-rows2.csv
"""
import csv, json, glob, os, re, collections

ROOT = '/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026'
OUT = f'{ROOT}/data/out/delisted-rows2.csv'

# 旧区划码 -> 现行码（撤市设区等）
ADCODE_FIX = {'330283': '330213', '330132': '330106', '330125': '330110', '330183': '330111'}

geo = json.load(open(f'{ROOT}/web/data/county.geojson'))
BY_AD = {str(f['properties']['adcode']): f['properties']['name'] for f in geo['features']}
BY_NAME = {}
for ad, nm in BY_AD.items():
    BY_NAME[nm] = ad
    if nm.endswith('市'):
        BY_NAME[nm[:-1]] = ad
    if nm.endswith('县'):
        BY_NAME[nm[:-1]] = ad
    if nm.endswith('区'):
        BY_NAME[nm[:-1]] = ad

HDR = {
    'code': ['统一编号', '隐患点编号', '原隐患点编号', '地质灾害隐患点统一编号', '编号'],
    'name': ['隐患点名称', '原地质灾害隐患点名称', '地质灾害隐患点名称', '名称', '灾害点名称'],
    'town': ['乡镇（街道）', '乡（镇、街道）', '镇（街道）', '乡镇', '所在乡镇', '属地', '乡、镇', '镇街'],
    'disposal': ['核销条件', '核销原因', '核销理由', '核销依据'],
    'pp': ['威胁人数（人）', '原威胁人数（人）', '威胁人数', '原威胁人数', '人数'],
    'hh': ['威胁户数（户）', '威胁户数', '户数'],
    'scale': ['隐患规模（m3）', '隐患规模（m³）', '规模（m3）', '规模', '隐患点规模'],
    'type': ['隐患类型', '类型'],
    'object': ['威胁对象'],
}
CODE_RE = re.compile(r'\b(33\d{10})\b')

def norm(c):
    return re.sub(r'\s+', '', c or '')

def col_map(header_cells):
    m = {}
    for i, cell in enumerate(header_cells):
        h = norm(cell)
        if not h:
            continue
        for key, aliases in HDR.items():
            if key in m:
                continue
            for a in aliases:
                if norm(a) == h or (len(h) <= 14 and norm(a) in h):
                    m[key] = i
                    break
    return m

def is_header_row(cells):
    joined = ''.join(norm(c) for c in cells)
    hits = 0
    for aliases in HDR.values():
        for a in aliases:
            if norm(a) and norm(a) in joined:
                hits += 1
                break
    return hits >= 2 and not CODE_RE.search(joined)

CH_NUM = re.compile(r'^\d{1,4}(\.\d+)?$')

def _sem(label, vals):
    """表头语义打分：该标签下的值里有多少比例「长得像这个标签该有的样子」。"""
    h = norm(label)
    n = len(vals)
    if not n:
        return 0.0
    def ok(f):
        return sum(1 for v in vals if (not v) or f(v)) / n
    if ('户数' in h) or ('人数' in h):
        return ok(lambda v: CH_NUM.match(v) is not None)
    if ('经' in h) or ('纬' in h) or ('坐标' in h):
        return ok(lambda v: re.search(r'[\u00b0\u2032\u2033\'\"]', v) is not None)
    if '编号' in h:
        return ok(lambda v: re.fullmatch(r'\d{9,13}', v) is not None)
    if ('名称' in h) or ('位置' in h) or ('地点' in h):
        return ok(lambda v: re.search(r'[\u4e00-\u9fa5]{4,}', v) is not None and not re.fullmatch(r'[\d.]+', v))
    if '规模' in h:
        return ok(lambda v: re.search(r'\d', v) is not None)
    if '序号' in h:
        return ok(lambda v: re.fullmatch(r'\d{1,3}', v) is not None)
    if ('时间' in h) or ('日期' in h):
        return ok(lambda v: re.search(r'\d{4}', v) is not None)
    if ('乡镇' in h) or ('街道' in h) or ('镇' in h):
        return ok(lambda v: re.search(r'[\u4e00-\u9fa5]', v) is not None and len(v) <= 12)
    return 0.5

def rebuild_header(tbl, hi, maxw):
    """两行表头 + 合并单元格：顶层表头里有 1 格实际横跨 2 列。
    枚举把子表头插进顶层表头的哪个位置，用列语义打分择优选。返回 (score, leaves) 或 None。"""
    top = [norm(c) for c in tbl[hi]]
    if hi + 2 >= len(tbl):
        return None
    sub = [norm(c) for c in tbl[hi + 1]]
    if not sub or not all(sub) or len(sub) > 3:
        return None
    dats = [[norm(c) for c in r] for r in tbl[hi + 2:] if r and len(r) == maxw]
    if not dats:
        return None
    best = None
    for k in range(len(top)):
        leaves = top[:k] + sub + top[k + 1:]
        if len(leaves) != maxw:
            continue
        s = (_sem(leaves[k], [r[k] for r in dats]) +
             _sem(leaves[k + 1], [r[k + 1] for r in dats])) / 2
        if best is None or s > best[0]:
            best = (s, leaves)
    return best

def pick(cells, cmap, key):
    i = cmap.get(key)
    if i is None or i >= len(cells):
        return ''
    return norm(cells[i])

DATES = re.compile(r'^(20\d{2})-(\d{2})-(\d{2})$')

def fix_date(dh, text, url):
    """date_hint 可能错位（如 0217-08-20）。先用合格年份判定，不行再从正文「公布日期」
    或 URL 的 /art/YYYY/M/D/ 取；都取不到就留空，不猜。"""
    s = (dh or '')[:10]
    if DATES.match(s):
        return s
    m = re.search(r'公布日期[:：]?\s*(20\d{2})-(\d{1,2})-(\d{1,2})', text or '')
    if m:
        return '%s-%02d-%02d' % (m.group(1), int(m.group(2)), int(m.group(3)))
    m = re.search(r'/art/(20\d{2})/(\d{1,2})/(\d{1,2})/', url or '')
    if m:
        return '%s-%02d-%02d' % (m.group(1), int(m.group(2)), int(m.group(3)))
    return ''

recs, seen = [], set()
files = [f for f in glob.glob(f'{ROOT}/data/raw/*.json') if re.fullmatch(r'[0-9a-f]{16}\.json', os.path.basename(f))]
for f in sorted(files):
    d = json.load(open(f))
    url, title = d.get('url') or '', d.get('title') or ''
    # 收：核销 / 销号 / 核减；排：防治方案 / 规划 / 解读 —— 这些页里的是存量清单不是销号清单
    if not any(k in title for k in ('核销', '销号', '核减')):
        continue
    if any(k in title for k in ('防治方案', '规划', '政策解读', '工作方案')):
        continue
    for tbl in (d.get('tables') or []):
        if len(tbl) < 2:
            continue
        # 找表头行：取前 4 行里最像表头的那一行
        hi, cmap = None, None
        for i in range(min(4, len(tbl))):
            cm = col_map(tbl[i])
            if len(cm) >= 2:
                hi, cmap = i, cm
                break
        if cmap is None or 'name' not in cmap:
            continue
        # 合并表头重建：数据行比顶层表头宽，说明顶层表头里有单元格横跨两列
        # 数据行宽度只可能比顶层表头宽 1~3 列；取出现次数最多的宽度，同票取宽的
        tp = tbl[hi]
        cand = collections.Counter(len(r) for r in tbl[hi + 2:] if r and len(tp) < len(r) <= len(tp) + 3)
        maxw = max(cand.items(), key=lambda kv: (kv[1], kv[0]))[0] if cand else 0
        if maxw and maxw > len(tbl[hi]):
            rb = rebuild_header(tbl, hi, maxw)
            if rb and rb[0] >= 0.6:
                cm2 = col_map(rb[1])
                if 'name' in cm2:
                    cmap, hi = cm2, hi + 1
        # 子表头（下一行是 ['编号','名称'] 这种）
        sub = hi + 1
        if sub < len(tbl) and is_header_row(tbl[sub]) is False:
            joined = ''.join(norm(c) for c in tbl[sub])
            if joined in ('编号名称', '名称编号', '编号', '名称'):
                extra = col_map(tbl[sub])
                for k, v in extra.items():
                    cmap.setdefault(k, v)
                hi = sub
        last_town = ''
        for row in tbl[hi + 1:]:
            if not row or len(row) < 2:
                continue
            cells = [norm(c) for c in row]
            if is_header_row(cells):
                continue
            joined = ''.join(cells)
            code = pick(cells, cmap, 'code')
            if not re.fullmatch(r'\d{12}', code):
                m = CODE_RE.search(joined)
                code = m.group(1) if m else ''
            name = pick(cells, cmap, 'name')
            town = pick(cells, cmap, 'town') or last_town
            if town:
                last_town = town
            if not code:
                # 无编号兜底：必须有名称 + 核销条件，名称不能是纯数字
                if not name or re.fullmatch(r'[\d.]+', name) or len(name) < 4:
                    continue
            elif not name or re.fullmatch(r'\d{12}', name):
                # 名称列拿了编号：用该行最长的中文串
                cand = [c for c in cells if len(c) > len(code) and not re.fullmatch(r'[\d.]+', c)]
                name = max(cand, key=len) if cand else ''
                if not name:
                    continue
            if code:
                ad = ADCODE_FIX.get(code[:6], code[:6])
            else:
                ad = ''
                for nm, a in sorted(BY_NAME.items(), key=lambda x: -len(x[0])):
                    if nm in title:
                        ad = a
                        break
            key = code or (ad + '|' + name)
            if key in seen:
                continue
            seen.add(key)
            recs.append({
                'code': code, 'name': name, 'adcode': ad, 'town': town,
                'type': pick(cells, cmap, 'type'),
                'scale': pick(cells, cmap, 'scale'),
                'threat_hh': pick(cells, cmap, 'hh'),
                'threat_pp': pick(cells, cmap, 'pp'),
                'threat_obj': pick(cells, cmap, 'object'),
                'condition': pick(cells, cmap, 'disposal'),
                'src_url': url, 'src_title': title[:80],
                'issued': fix_date(d.get('date_hint'), d.get('text'), url),
            })

with open(OUT, 'w', newline='', encoding='utf-8-sig') as fh:
    w = csv.DictWriter(fh, fieldnames=list(recs[0].keys()))
    w.writeheader(); w.writerows(recs)

print('rows', len(recs))
print('with code', sum(1 for r in recs if r['code']))
print('with adcode', sum(1 for r in recs if r['adcode']))
print('with disposal', sum(1 for r in recs if r['condition']))
print('with pp', sum(1 for r in recs if r['threat_pp']))
print('with town', sum(1 for r in recs if r['town']))
print('counties', len({r['adcode'] for r in recs if r['adcode']}))
print('no-code rows', [ (r['name'][:24], r['adcode']) for r in recs if not r['code']][:12])
print('top', collections.Counter(r['adcode'] for r in recs if r['adcode']).most_common(8))