/* bake_stats.mjs —— 从 web/data/recs.json 预计算全站聚合数据，产出 web/data/stats.json
 * 为什么单独烘一遍：200 条记录在前端做聚合，每张图都要重复遍历 + 归并，
 * 归并规则还会散落在 JS 里改不动。烘成 json 之后前端只负责画，规则只此一处。
 * 运行：node bake_stats.mjs
 */
import fs from 'node:fs';

const RECS = new URL('./web/data/recs.json', import.meta.url);
const OUT  = new URL('./web/data/stats.json', import.meta.url);
const IDX  = new URL('./web/data/county-index.json', import.meta.url);
const d = JSON.parse(fs.readFileSync(RECS, 'utf8'));
// 统计页只统计「已核销」轨（政府公告）；待核销轨在地图/县页/检索里单独呈现
const recs = d.recs.filter((r) => (r.kind || '已核销') === '已核销');
const allCounty = JSON.parse(fs.readFileSync(IDX, 'utf8'));   // [[adcode,name],...] 90 条

const yearOf = (s) => { const m = String(s || '').match(/((?:19|20)\d{2})/); return m ? +m[1] : null; };

/* ---------- 地级市：adcode 前 4 位 ---------- */
const CITY = {
  '3301': '杭州市', '3302': '宁波市', '3303': '温州市', '3304': '嘉兴市',
  '3305': '湖州市', '3306': '绍兴市', '3307': '金华市', '3308': '衢州市',
  '3309': '舟山市', '3310': '台州市', '3311': '丽水市',
};
const cityOf = (ad) => CITY[String(ad).slice(0, 4)] || '浙江省';
const NAME_OF = new Map(allCounty);

/* ---------- 灾害类型：把「地面塌陷」并进「塌陷」 ---------- */
const TYPE_FIX = { '地面塌陷': '塌陷' };
const typeOf = (r) => TYPE_FIX[r.type] || r.type || '未写明';

/* ---------- 核销条件：公告原文极脏，必须先归并才能上图 ----------
 * 原文样例：工程治理 / 已工程治理 / 工程治理竣工验收意见及核销报告 / 应急工程治理 /
 * 避让搬迁 / 搬治结合 / 应急排险 / 地质环境条件改变
 * 另有 8 / 9 / 38 / 212 / 0 / 30°36′36" —— 抓取时错列到「规模」「人数」的残留，
 * 不是核销条件，一律归「公告未写明」，不硬猜。
 */
const DISPOSAL_RULES = [
  ['工程治理',       /工程治理|工程治理后核减/],
  ['避让搬迁',       /避让搬迁|搬治结合|搬迁/],
  ['应急排险治理',   /应急/],
  ['地质环境条件改变', /地质环境条件改变|自然/],
];
function disposalRaw(r) {
  const s = String(r.disposal || '').trim();
  if (!s) return null;
  if (/^[\d.]+$/.test(s) || /[°′″]/.test(s)) return null;   // 解析残留
  for (const [name, re] of DISPOSAL_RULES) if (re.test(s)) return name;
  return null;
}
const disposalOf = (r) => disposalRaw(r) || '公告未写明';

/* ---------- 原威胁人数：只认纯数字，文字（"行人车辆"）算无数字 ---------- */
function ppOf(r) {
  const s = String(r.pp == null ? '' : r.pp).trim();
  return /^\d+$/.test(s) ? +s : null;
}
const PP_BANDS = [
  { key: 'ge100',   label: '100 人以上' },
  { key: 'b30_100', label: '30–100 人' },
  { key: 'lt30',    label: '30 人以下' },
  { key: 'none',    label: '公告未给人数' },
];
function ppBand(r) {
  const n = ppOf(r);
  if (n == null) return 'none';
  if (n >= 100) return 'ge100';
  if (n >= 30) return 'b30_100';
  return 'lt30';
}

/* ---------- 年份 ---------- */
const years = recs.map((r) => yearOf(r.issued)).filter(Boolean);
const y0 = Math.min(...years), y1 = Math.max(...years);
const YEAR_LIST = [];
for (let y = y0; y <= y1; y++) YEAR_LIST.push(y);

const tally = (fn) => { const m = new Map(); for (const r of recs) { const k = fn(r); m.set(k, (m.get(k) || 0) + 1); } return m; };

const typeOrder = [...new Set(recs.map(typeOf))].sort((a, b) =>
  recs.filter((r) => typeOf(r) === b).length - recs.filter((r) => typeOf(r) === a).length);

const yearMatrix = YEAR_LIST.map((y) => {
  const row = { year: y, total: 0, byType: {} };
  for (const t of typeOrder) row.byType[t] = 0;
  for (const r of recs) { if (yearOf(r.issued) !== y) continue; row.byType[typeOf(r)]++; row.total++; }
  return row;
});

const typeCounts = typeOrder.map((t) => ({ label: t, value: recs.filter((r) => typeOf(r) === t).length }));

const dispMap = tally(disposalOf);
const dispOrder = ['工程治理', '避让搬迁', '应急排险治理', '地质环境条件改变', '公告未写明'];
const dispCounts = dispOrder.filter((k) => dispMap.get(k)).map((k) => ({ label: k, value: dispMap.get(k) }));

const ppCounts = PP_BANDS.map((b) => ({ key: b.key, label: b.label, value: recs.filter((r) => ppBand(r) === b.key).length }));
const ppSum = recs.reduce((a, r) => a + (ppOf(r) || 0), 0);
const ppNum = recs.filter((r) => ppOf(r) != null).length;

const tagMap = new Map();
for (const r of recs) for (const t of (r.tags || [])) {
  const cur = tagMap.get(t.factor) || { label: t.factor, value: 0, rank: t.rank };
  cur.value++; tagMap.set(t.factor, cur);
}
const tagCounts = [...tagMap.values()].sort((a, b) => b.value - a.value);

/* ---------- 县：排行 + 逐年 + 类型 + 处置 + 人数（县页图表用） ---------- */
const cMap = new Map();
for (const r of recs) {
  const ad = r.adcode;
  let c = cMap.get(ad);
  if (!c) {
    c = { adcode: ad, name: NAME_OF.get(ad) || r.county || ad, city: cityOf(ad),
      value: 0, ppSum: 0, ppN: 0, tagged: 0, disposalKnown: 0,
      byYear: {}, byType: {}, byDisposal: {}, byPp: {} };
    cMap.set(ad, c);
  }
  c.value++;
  const pp = ppOf(r); if (pp != null) { c.ppSum += pp; c.ppN++; }
  if (r.tags && r.tags.length) c.tagged++;
  if (disposalRaw(r)) c.disposalKnown++;
  const y = yearOf(r.issued); if (y) c.byYear[y] = (c.byYear[y] || 0) + 1;
  c.byType[typeOf(r)] = (c.byType[typeOf(r)] || 0) + 1;
  c.byDisposal[disposalOf(r)] = (c.byDisposal[disposalOf(r)] || 0) + 1;
  c.byPp[ppBand(r)] = (c.byPp[ppBand(r)] || 0) + 1;
}
const countyRank = [...cMap.values()].sort((a, b) => b.value - a.value);

/* ---------- 月度节奏：公告里写的核销月份 ----------
 * 行数峰不等于行政节点：4 月 60 行里 49 行来自 3 份公告（批量披露的假峰），
 * 12 月 50 行出自 18 份才是覆盖面最广的月份。旧版「汛前排查 / 年终汇总」的
 * 因果归因已撤——落款月份只是行文时间，不能据此推断灾害月份或行政节点。
 * 故每月同时烘「记录行」与「公告份」两个口径，图上并排呈现。
 */
const MONTH = Array.from({ length: 12 }, (_, i) => ({ m: i + 1, value: 0 }));
let monthUnknown = 0;
for (const r of recs) {
  const s = String(r.issued || '');
  const mm = s.match(/-(\d{2})(?:-|$)/);
  const m = mm ? +mm[1] : 0;
  if (m >= 1 && m <= 12) MONTH[m - 1].value++; else monthUnknown++;
}

/* ---------- 人数分档：本站样本 vs 省厅全量（口径必须并列） ----------
 * 省厅 2022 年口径：累计核销 6308 处；本站只收到 181 条公开可查的。
 * 两边的分档比例差得很远 —— 这正是"公开数据不能当全量用"的证据，
 * 图上必须并排，不能只画一边。
 */
const PROV_PP = { ge100: 459, b30_100: 1081, lt30: 4768 };
const PROV_N = 6308;
const ppCompare = PP_BANDS.slice(0, 3).map((b) => {
  const ours = recs.filter((r) => ppBand(r) === b.key).length;
  const prov = PROV_PP[b.key];
  return { key: b.key, label: b.label, ours, oursPct: Math.round(ours / ppNum * 1000) / 10,
    prov, provPct: Math.round(prov / PROV_N * 1000) / 10 };
});

/* ---------- 档案完整度：做核销档案归档时真正要逐条核的五项 ---------- */
const completeness = [
  { label: '有隐患点编号',   value: recs.filter((r) => r.code && String(r.code).trim()).length },
  { label: '能定位到年份',   value: recs.filter((r) => yearOf(r.issued)).length },
  { label: '写明灾害类型',   value: recs.filter((r) => r.type && String(r.type).trim()).length },
  { label: '写明核销条件',   value: recs.filter((r) => disposalRaw(r)).length },
  { label: '写明威胁人数',   value: ppNum },
  { label: '能读出成因线索', value: recs.filter((r) => r.tags && r.tags.length).length },
].map((x) => ({ ...x, pct: Math.round(x.value / recs.length * 1000) / 10 }));

const annPages = new Set(recs.map((r) => r.src)).size;

/* ---------- 公告份数口径（红队 1/5）：行＝表格条目，份＝独立公告文件 ----------
 * 一份公告可含多行（平均 3.1 行），只画行数会把「一份长表」误读成「核销频繁」。
 * 年份 / 月份 / 县级各图同时给出两个口径。份按 src 去重，与行同用落款日期。
 */
const srcCount = (list) => { const m = new Map(); for (const r of list) m.set(r.src, (m.get(r.src) || 0) + 1); return m; };
for (const row of yearMatrix) {
  const sc = srcCount(recs.filter((r) => yearOf(r.issued) === row.year));
  row.ann = sc.size;
  row.annMax = sc.size ? Math.max(...sc.values()) : 0;
}
for (const mo of MONTH) {
  mo.ann = new Set(recs.filter((r) => { const mm = String(r.issued || '').match(/-(\d{2})(?:-|$)/); return mm && +mm[1] === mo.m; }).map((r) => r.src)).size;
}
for (const c of countyRank) c.ann = new Set(recs.filter((r) => r.adcode === c.adcode).map((r) => r.src)).size;
const rankAnn = [...countyRank].sort((a, b) => (b.ann - a.ann) || (b.value - a.value))
  .map((c) => ({ adcode: c.adcode, name: c.name, city: c.city, value: c.value, ann: c.ann }));
const aprRecs = recs.filter((r) => { const mm = String(r.issued || '').match(/-(\d{2})(?:-|$)/); return mm && +mm[1] === 4; });
const aprSc = srcCount(aprRecs);
const aprTop3 = [...aprSc.values()].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
const monthPeak = {
  aprilRows: aprRecs.length, aprilAnn: aprSc.size, aprilTop3Rows: aprTop3,
  aprilTop3Share: aprRecs.length ? Math.round(aprTop3 / aprRecs.length * 100) : 0,
  decRows: MONTH[11].value, decAnn: MONTH[11].ann,
};
// 未见核销轨重分类（红队 2/5）：hazard＝隐患公告（红阶），event＝事件记录（中性）
const pend = d.recs.filter((r) => (r.kind || '已核销') !== '已核销');
const pending = {
  nh: pend.filter((r) => r.pclass === 'hazard').length,
  ne: pend.filter((r) => r.pclass !== 'hazard').length,
  src_h: new Set(pend.filter((r) => r.pclass === 'hazard').map((r) => r.src)).size,
  src_e: new Set(pend.filter((r) => r.pclass !== 'hazard').map((r) => r.src)).size,
  src_p: new Set(pend.map((r) => r.src)).size,
  src_d: annPages,
};

const out = {
  built: new Date().toISOString().slice(0, 10),
  n: recs.length,
  yearRange: [y0, y1],
  years: yearMatrix,
  types: typeCounts,
  disposal: dispCounts,
  disposalUnparsed: recs.length - recs.filter((r) => disposalRaw(r) || String(r.disposal || '').trim() === '').length,
  pp: { bands: ppCounts, sum: ppSum, withNumber: ppNum },
  tags: tagCounts,
  months: MONTH,
  monthUnknown,
  ppCompare,
  completeness,
  counties: { rank: countyRank, rankAnn, withRecords: countyRank.length, total: allCounty.length },
  // 十一个市全部列出：某市 0 条也是结论（这个市一个县都没公开），
  // 只画有记录的市会让"覆盖率"这张图少掉一半意思。
  cities: [...new Set([...Object.values(CITY), ...countyRank.map((c) => c.city)])].map((city) => {
    const inCity = countyRank.filter((c) => c.city === city);
    const countyTotal = allCounty.filter(([ad]) => cityOf(ad) === city).length;
    return { city, value: inCity.reduce((a, c) => a + c.value, 0),
      counties: inCity.length, countyTotal,
      pct: Math.round(inCity.length / countyTotal * 100) };
  }).sort((a, b) => b.value - a.value),
  announcements: annPages,
  monthPeak,
  pending,
  province: { delistedTotal: 6308, bands: { ge100: 459, b30_100: 1081, lt30: 4768 }, stock: 504, stockBands: { ge100: 28, b30_100: 69, lt30: 407 } },
};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('wrote stats.json', JSON.stringify(out).length, 'B');
console.log('n=', out.n, 'byType=', typeCounts.map((x) => x.label + ':' + x.value).join(' '));
console.log('disposal=', dispCounts.map((x) => x.label + ':' + x.value).join(' '));
console.log('pp=', ppCounts.map((x) => x.label + ':' + x.value).join(' '), 'sum=', ppSum, 'n=', ppNum);
console.log('years=', yearMatrix.map((r) => r.year + ':' + r.total).join(' '));
console.log('complete=', completeness.map((x) => x.label + ':' + x.pct + '%').join(' '));
console.log('cities=', out.cities.map((c) => c.city + ':' + c.value + '/' + c.countyTotal).join(' '));
console.log('months=', MONTH.map((x) => x.m + ':' + x.value).join(' '), 'unknown=', monthUnknown);
console.log('ppCompare=', ppCompare.map((x) => x.label + ' 本站' + x.oursPct + '% 省厅' + x.provPct + '%').join(' | '));
console.log('counties=', countyRank.length, '/', allCounty.length, 'annPages=', annPages);