#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""红队通报 1/5 + 2/5 的数据层修复（可复现、可审计）。

做两件事：
1) 给 54 条「未检索到核销公告」的公开记录逐条重分类（pclass）：
   - hazard：政府隐患点/危险区/责任人公告、官方年度防治方案等，载明现存隐患，
     属合法「现存隐患·未见核销」，地图保留用户指定的红阶。
   - event：成功避险/治理进展/招投标/监测巡查/防治动态/灾情核定/历史报道与论文，
     是事件或工作记录，不是行政状态证据，地图改中性标记、不再以红阶暗示危险。
   分类依据逐条写在 pwhy，并汇总进来源页。
2) 为统计页补「公告份数」口径（ann）：年份/月份/县级各图同时给出记录行与公告份。
   份＝独立公告文件数（按 src 去重），行＝公告表格里的隐患点条目；一份公告可含多行。

只改 recs.json / stats.json，不动原始公告抓取结果。
"""
import json, collections, os, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.normpath(os.path.join(HERE, '..', '..', 'web', 'data'))

# ---- 1. 逐条分类 -----------------------------------------------------------
# 真隐患点公告 / 官方现存隐患文书（保留红轨）
HAZARD = {
    '331125P002': '云和县政府《地质灾害隐患点公告》，载明现存隐患点',
    '330522P001': '长兴县政府《关于长兴814群发性泥石流地质灾害隐患点的公告》，载明现存隐患点',
    '330522P002': '长兴县政府《关于长兴814群发性泥石流地质灾害隐患点的公告》，载明现存隐患点',
    '330602P001': '越城区政府《关于越城区2022年现状地质灾害隐患点的公告》，载明现存隐患点',
    '330602P002': '越城区政府《关于越城区2022年现状地质灾害隐患点的公告》，载明现存隐患点',
    '330921P002': '《2026年舟山市地质灾害隐患点及防治责任人公告》，载明现存隐患点与责任人',
    '330922P002': '《2026年舟山市地质灾害隐患点及防治责任人公告》，载明现存隐患点与责任人',
    '330803P002': '《衢州市现状地质灾害隐患点监测人、责任人公示》（官方公示，转载于百家号），载明现存隐患点',
    '330727P001': '磐安县政府《关于划定新渥街道屋楼村黄毛岗滑坡地质灾害危险区的公告》，官方划定现存危险区',
    '330802P001': '柯城区政府办公室印发《2025年地质灾害防治方案》，官方年度方案载明现存风险防范区，非新闻',
}

# 事件 / 工作记录（改中性标记），按性质归组给出理由
EVENT_GROUPS = [
    ('成功避险·通报表扬', '成功避险典型案例或通报表扬类新闻，证明人员已转移处置，不是「政府未核销」的证据',
     ['331126P002', '331124P002', '331122P001', '331181P001', '331181P002',
      '330326P001', '330326P002', '330803P001']),
    ('灾害·险情报道', '灾害或险情的新闻报道，记录事件发生，非隐患点现状公告',
     ['331124P001', '331124P003', '331082P001', '330112P001', '330328P001',
      '330328P002', '330328P003', '330329P001', '330327P001', '330327P002',
      '331023P001', '331125P001']),
    ('治理进展·招投标·成果', '治理进展、工程招投标或防治成果类材料，证明正在或已经治理，非未核销证据',
     ['330110P001', '330683P001', '330921P001', '330881P002', '330825P001',
      '330604P001', '330723P002']),
    ('监测·巡查·防治动态', '监测安装、巡查排查或防治工作动态类新闻，非隐患点现状公告',
     ['330523P001', '330523P002', '330683P002', '330683P003', '330603P001',
      '330922P001', '331024P001', '331024P002', '331024P003', '331127P001',
      '330881P003']),
    ('灾情核定·历史报道·论文', '灾情核定信息、历史报道或论文，记录历史事件，时点久远，大概率早已处置，本站仅未检索到公告',
     ['330822P001', '330822P002', '330822P003', '331126P001', '330881P001',
      '330723P001']),
]
EVENT = {}
for label, reason, ids in EVENT_GROUPS:
    for i in ids:
        EVENT[i] = (label, reason)


def classify():
    recs = json.load(open(os.path.join(DATA, 'recs.json'), encoding='utf-8'))
    pend = [r for r in recs['recs'] if r.get('kind') != '已核销']
    ids = {r['id'] for r in pend}
    covered = set(HAZARD) | set(EVENT)
    assert covered == ids, ('分类未覆盖全部待核销记录', ids - covered, covered - ids)
    assert not (set(HAZARD) & set(EVENT)), 'hazard/event 重叠'
    for r in pend:
        if r['id'] in HAZARD:
            r['pclass'] = 'hazard'
            r['pwhy'] = HAZARD[r['id']]
        else:
            label, reason = EVENT[r['id']]
            r['pclass'] = 'event'
            r['pgroup'] = label
            r['pwhy'] = reason
    nh = sum(1 for r in pend if r['pclass'] == 'hazard')
    ne = sum(1 for r in pend if r['pclass'] == 'event')
    src_h = len({r['src'] for r in pend if r['pclass'] == 'hazard'})
    src_e = len({r['src'] for r in pend if r['pclass'] == 'event'})
    src_p = len({r['src'] for r in pend})
    src_d = len({r['src'] for r in recs['recs'] if r.get('kind') == '已核销'})
    m = recs['meta']
    m['pendingHazard'] = nh
    m['pendingEvent'] = ne
    m['srcDone'] = src_d
    m['srcPending'] = src_p
    m['srcHazard'] = src_h
    m['srcEvent'] = src_e
    m['reclassified'] = datetime.date.today().isoformat()
    json.dump(recs, open(os.path.join(DATA, 'recs.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, separators=(',', ':'))
    print('待核销重分类：hazard %d 条（%d 源）/ event %d 条（%d 源）；已核销公告 %d 份'
          % (nh, src_h, ne, src_e, src_d))
    return recs, dict(nh=nh, ne=ne, src_h=src_h, src_e=src_e, src_p=src_p, src_d=src_d)


# ---- 2. 公告份数口径 -------------------------------------------------------
def bake_ann(recs, summary):
    stats = json.load(open(os.path.join(DATA, 'stats.json'), encoding='utf-8'))
    done = [r for r in recs['recs'] if r.get('kind') == '已核销']

    def yr(r):
        s = r.get('issued') or ''
        return s[:4] if len(s) >= 4 and s[:4].isdigit() else None

    def mo(r):
        s = r.get('issued') or ''
        return s[5:7] if len(s) >= 7 and s[5:7].isdigit() else None

    # 年份：份数 + 单份最大行数
    ysrc = collections.defaultdict(set)
    ycnt = collections.defaultdict(collections.Counter)
    for r in done:
        y = yr(r)
        if y:
            ysrc[y].add(r['src'])
            ycnt[y][r['src']] += 1
    for row in stats['years']:
        y = str(row['year'])
        row['ann'] = len(ysrc.get(y, ()))
        row['annMax'] = max(ycnt[y].values()) if ycnt.get(y) else 0

    # 月份：份数
    msrc = collections.defaultdict(set)
    for r in done:
        m = mo(r)
        if m:
            msrc[m].add(r['src'])
    for row in stats['months']:
        row['ann'] = len(msrc.get('%02d' % row['m'], ()))

    # 县级：每县份数；另给按份数排序的榜
    csrc = collections.defaultdict(set)
    for r in done:
        csrc[r['adcode']].add(r['src'])
    for row in stats['counties']['rank']:
        row['ann'] = len(csrc.get(row['adcode'], ()))
    rank_ann = sorted(stats['counties']['rank'],
                      key=lambda c: (-c['ann'], -c['value']))
    stats['counties']['rankAnn'] = [
        {k: c[k] for k in ('adcode', 'name', 'city', 'value', 'ann')} for c in rank_ann]

    # 4 月假峰量化（供月份图批注与图注）
    apr = [r for r in done if mo(r) == '04']
    ac = collections.Counter(r['src'] for r in apr)
    top3 = sum(n for _, n in ac.most_common(3))
    stats['monthPeak'] = {
        'aprilRows': len(apr), 'aprilAnn': len(ac), 'aprilTop3Rows': top3,
        'aprilTop3Share': round(top3 / len(apr) * 100) if apr else 0,
        'decRows': sum(1 for r in done if mo(r) == '12'),
        'decAnn': len(msrc.get('12', ())),
    }
    stats['announcements'] = len({r['src'] for r in done})
    stats['pending'] = summary
    stats['built'] = datetime.date.today().isoformat()
    json.dump(stats, open(os.path.join(DATA, 'stats.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, separators=(',', ':'))
    print('公告份数口径已写入：announcements=%d；4 月 %d 行/%d 份（前 3 份占 %d 行=%d%%）；12 月 %d 行/%d 份'
          % (stats['announcements'], stats['monthPeak']['aprilRows'], stats['monthPeak']['aprilAnn'],
             stats['monthPeak']['aprilTop3Rows'], stats['monthPeak']['aprilTop3Share'],
             stats['monthPeak']['decRows'], stats['monthPeak']['decAnn']))
    print('按份数前 5 县：', [(c['name'], c['ann'], c['value']) for c in rank_ann[:5]])


if __name__ == '__main__':
    recs, summary = classify()
    bake_ann(recs, summary)