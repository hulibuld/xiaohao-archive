/* 销号 · 浙江省地质灾害隐患点核销档案 */
import './clock.js';
import './charts.js';
import { DATA_VER } from './assets-ver.js';

(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // 1..4 档暖色，与"无数据"的冷灰拉开色相
  const RAMPS = ['#f2dcb6', '#dcae74', '#c07f45', '#9d5228'];
  // 隐患公告轨（真隐患点/危险区/责任人公告，未见核销）用红阶（浅→深，用户指定）：
  // 与核销暖褐阶拉开色相，避开蓝（蓝会与水体/湖色混淆）。它不是行政状态，只是「本站没查到核销公告」。
  const RAMPS_P = ['#f7e3de', '#e7b3a9', '#cf6b52', '#a12c1c'];
  // 事件记录轨（成功避险/治理进展/防治动态/灾情核定/历史报道）：中性冷灰，单色不分档，
  // 不以深浅暗示危险程度——新闻不是行政状态证据，更不是「政府未作为」。
  const EVENT_HEX = '#b3ab99';
  const NONE_HEX = '#dcd6c8';
  const RANK_COLOR = ['#c0392b', '#2c6fa8', '#2f7d4f'];

  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

  // 地形一块地 = 经度 118°–123°、2 个世界单位宽。地面比例尺要靠它换算成米。
  const LON_SPAN = 5, LAT_MID = 29.125, WORLD_W = 2.0;
  const M_PER_WORLD = (LON_SPAN * 111320 * Math.cos(LAT_MID * Math.PI / 180)) / WORLD_W;
  const FOV = 34;

  let DATA = null;
  let STATS = null;
  let byAd = new Map();
  let ORDER = [];
  let activeYear = 2026;
  let playTimer = null;
  let activeAd = null;
  let TP = null;
  let TC = null;
  let TC_READY = false;
  let MAXN = 1;   // 已核销记录行最大县
  let MAXA = 1;   // 已核销公告份数最大县
  let MAXH = 1;   // 隐患公告最大县
  let MAXE = 1;   // 事件记录最大县
  // 深档案条目按县归属索引，供地图悬浮窗红色简要标注
  const ARC_BY_AD = new Map();
  function buildArcByAd(d) {
    ARC_BY_AD.clear();
    const counties = [...byAd.values()];
    for (const it of (d && d.items) || []) {
      for (const c of counties) {
        if (it.place && c.name && it.place.includes(c.name)) {
          const arr = ARC_BY_AD.get(String(c.adcode)) || [];
          arr.push(it);
          ARC_BY_AD.set(String(c.adcode), arr);
          break;
        }
      }
    }
  }
  let LAYER = 'count';
  let NDVI_DATES = {};
  let POP = null;
  let CENTROIDS = null;
  const weatherCache = new Map();

  function yearOf(s) {
    if (!s) return null;
    const m = String(s).match(/((?:19|20)\d{2})/);
    return m ? +m[1] : null;
  }
  // 年份优先取公告落款；落款缺失时回退公告 URL 里的年份（如磐安 3 条 issued 为空、
  // 但 src 含 /2025/）。仍不可恢复的不参与任何年份着色。
  const recYear = (r) => yearOf(r.issued) || yearOf(r.src);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');

  /* ---------- 口径 + 每县计数（受年份过滤影响） ---------- */
  let TRACK = 'all';   // all | yes（已核销） | pending（未见核销公告）
  let CALIBER = 'rows'; // rows（记录行） | ann（公告份数）——地图暖阶口径切换
  let TOP_METRIC = 'rows'; // 县级 TOP 图排序口径：rows | ann
  const kindOf = (r) => r.kind || '已核销';
  const pclassOf = (r) => r.pclass || 'event';   // hazard（隐患公告） | event（事件记录）
  const inTrack = (r) => TRACK === 'all' || kindOf(r) === (TRACK === 'yes' ? '已核销' : '待核销');
  const trackNoun = () => TRACK === 'pending' ? '未见核销记录' : TRACK === 'yes' ? '核销记录' : '公开记录';
  function countsAt(year, kind, pclass) {
    const m = new Map();
    for (const r of DATA.recs) {
      if (kind && kindOf(r) !== kind) continue;
      if (pclass && pclassOf(r) !== pclass) continue;
      const y = recYear(r);
      if (year && y != null && y > year) continue;
      m.set(r.adcode, (m.get(r.adcode) || 0) + 1);
    }
    return m;
  }
  // 每县公告份数（已核销轨，按 src 去重，受年份过滤）
  function annAt(year) {
    const seen = new Map();
    for (const r of DATA.recs) {
      if (kindOf(r) !== '已核销') continue;
      const y = recYear(r);
      if (year && y != null && y > year) continue;
      let s = seen.get(r.adcode);
      if (!s) { s = new Set(); seen.set(r.adcode, s); }
      s.add(r.src);
    }
    const m = new Map();
    for (const [ad, s] of seen) m.set(ad, s.size);
    return m;
  }

  // 条数分布极偏（一半县只有 1-2 条，淳安 25 条），线性分档会把 20 多个县
  // 全压进最浅一档，看起来像"没数据"。开方分级让低值区间也分得开。
  function rampColor(n, maxN, cool) {
    if (!n) return NONE_HEX;
    const i = Math.max(0, Math.min(3, Math.ceil(Math.sqrt(n / maxN) * 4) - 1));
    return (cool ? RAMPS_P : RAMPS)[i];
  }
  // 四态：已核销（暖阶，行/份可切）＞ 隐患公告（红阶）＞ 事件记录（中性单色）＞ 无公开记录。
  // 事件记录不再以红阶暗示危险——新闻不是行政状态证据。
  const countyColorAt = (yes, haz, evt, ann) => (ad) => {
    const n = yes.get(ad) || 0, h = haz.get(ad) || 0, e = evt.get(ad) || 0, a = ann.get(ad) || 0;
    const warmN = CALIBER === 'ann' ? a : n;
    const warmMax = CALIBER === 'ann' ? MAXA : MAXN;
    if (TRACK === 'yes') return warmN ? { col: hex(rampColor(warmN, warmMax)), emphasis: 0 } : { col: hex(NONE_HEX), emphasis: 0 };
    if (TRACK === 'pending') return h ? { col: hex(rampColor(h, MAXH, true)), emphasis: 0 } : (e ? { col: hex(EVENT_HEX), emphasis: 0 } : { col: hex(NONE_HEX), emphasis: 0 });
    if (n) return { col: hex(rampColor(warmN, warmMax)), emphasis: 0 };
    if (h) return { col: hex(rampColor(h, MAXH, true)), emphasis: 0 };
    return e ? { col: hex(EVENT_HEX), emphasis: 0 } : { col: hex(NONE_HEX), emphasis: 0 };
  };
  const mapsAt = (year) => [countsAt(year, '已核销'), countsAt(year, '待核销', 'hazard'), countsAt(year, '待核销', 'event'), annAt(year)];
  // countyColorAt 返回的 col 已经是 hex() 解出来的 [r,g,b]，这里不能再套一层 hex：
  // 套了会把数组当字符串切，通道被 parseInt 成 NaN，整块县染成纯红。
  const colorForAd = (ad) => countyColorAt(...mapsAt(activeYear))(ad).col;

  /* ---------- 省图着色 ---------- */
  // 色阶分母固定为"全量数据的最大县"，不随年份重算：否则早期只有少数县浅色、
  // 越往后越深这件事就读不出来，拖动滑杆像没接上。
  function repaint() {
    if (!TP) return;
    TP.paint(countyColorAt(...mapsAt(activeYear)), { layer: LAYER });
  }

  /* ---------- 图例 ---------- */
  // 植被图逐年换纹理，图例必须写明当前看的是哪一年的观测；
  // 某年没有可用合成时如实说"显示最近一年"，不冒充当年数据。
  function ndviNote() {
    const y = String(activeYear);
    const m = NDVI_DATES[y];
    if (m) {
      if (typeof m === 'string') return y + ' 年生长季 MODIS 合成（' + m + '）';
      return y + ' 年生长季 Sentinel-2 与 MODIS 融合合成（' + m.from + ' 至 ' + m.to + '，' + m.scenes + ' 景最大值合成）';
    }
    const ks = Object.keys(NDVI_DATES).sort();
    if (!ks.length) return 'MODIS 生长季合成（250 m）';
    return y + ' 年无可用合成，显示 ' + ks[ks.length - 1] + ' 年观测';
  }
  const LEGENDS = {
    count: () => {
      const sw = (arr) => arr.map((c) => '<i class="lg-sw" style="background:' + c + '"></i>').join('');
      const cal = '<span class="cal-switch" role="group" aria-label="核销着色口径">' +
        '<button type="button" data-cal="rows" aria-pressed="' + (CALIBER === 'rows') + '" class="' + (CALIBER === 'rows' ? 'on' : '') + '">按记录行</button>' +
        '<button type="button" data-cal="ann" aria-pressed="' + (CALIBER === 'ann') + '" class="' + (CALIBER === 'ann' ? 'on' : '') + '">按公告份</button></span>';
      const warmT = CALIBER === 'ann' ? '核销公告份数' : '核销记录行';
      const warmMax = CALIBER === 'ann' ? MAXA : MAXN;
      let s = cal + '<span class="lg-t">' + warmT + '</span>' + sw(RAMPS) +
        '<span class="lg-note">少 → 多（最多 ' + warmMax + '）</span>';
      if (TRACK !== 'yes') {
        s += sw(RAMPS_P) + '<span class="lg-note">红＝隐患公告·未见核销（最多 ' + MAXH + '）</span>';
        s += '<i class="lg-sw" style="background:' + EVENT_HEX + '"></i><span class="lg-note">事件记录·未见核销</span>';
      }
      s += '<i class="lg-sw" style="background:' + NONE_HEX + '"></i><span class="lg-note">无公开记录</span>';
      return s;
    },
    ndvi: () => '<span class="lg-t">植被绿度</span>' +
      '<i class="lg-ramp" style="background:linear-gradient(90deg,#efe6d4,#cfd9a8,#79a35c,#2f6b3a)"></i>' +
      '<span class="lg-note">稀疏 → 茂密</span><i class="lg-sw" style="background:#d6d6ce"></i><span class="lg-note">无观测</span>' +
      '<span class="lg-note">' + ndviNote() + '</span>',
    landuse: () => '<span class="lg-t">土地利用</span>' +
      [['林地', '#3a6e40'], ['草地', '#a8c478'], ['耕地', '#dec97e'], ['建设用地', '#bc6e66'], ['裸地', '#d6cdbb'], ['水体', '#a9c6d8'], ['湿地', '#7eb2a8'], ['其他', '#dcd6c8']]
        .map((p) => '<i class="lg-sw" style="background:' + p[1] + '"></i><span class="lg-note">' + p[0] + '</span>').join('') +
      '<span class="lg-note">（2021 年数据·制图综合）</span>',
    elev: () => '<span class="lg-t">海拔·等高线</span>' +
      '<i class="lg-ramp" style="background:linear-gradient(90deg,#f0f4e8,#e2eccd,#c9dcac,#d8d69c,#d9be7c,#c9985e,#b0744a,#92563c,#6e3a2d)"></i>' +
      '<span class="lg-note">0 m → 2200 m</span>' +
      '<span class="lg-note">细线 100 m · 粗线 500 m</span>' +
      '<span class="lg-note">地形示意·垂直放大16倍·不可量测坡度</span>'
  };
  function drawLegend() {
    const b = $('#lgBox');
    if (b) b.innerHTML = (LEGENDS[LAYER] || LEGENDS.count)();
  }

  /* ---------- 指北 + 比例尺 ---------- */
  // 箭头整枚跟着主图转：yaw=0 时相机在 +Z 俯视，屏幕上方就是 -Z（正北）。
  // 屏幕坐标里正北方向 = (sin yaw, cos yaw)，从「朝上」顺时针转过的角就是 yaw 本身。
  // terrain3d 每帧把 view 对象回传进来（{yaw,pitch,dist,target}），不是 terrain 实例本身
  let VIEW = null;
  function updateNorth() {
    const el = activeAd ? $('#northC') : $('#northP');
    if (!el || !VIEW) return;
    el.style.transform = 'rotate(' + ((VIEW.yaw * 180) / Math.PI).toFixed(1) + 'deg)';
  }

  // 透视相机在 target 处的横向地面比例：视野宽 = 2·d·tan(fov/2)，对到像素高度上
  let SCL_T = 0;
  function updateScale() {
    const box = activeAd ? $('#scaleC') : $('#scaleP');
    const host = activeAd ? $('#cstage') : $('#stage');
    if (!box || !host || !VIEW) return;
    const hPx = host.clientHeight;
    if (!hPx) return;
    const mPerPx = (VIEW.dist * 2 * Math.tan((FOV / 2) * Math.PI / 180) / hPx) * M_PER_WORLD;
    const targetPx = 96;
    const raw = mPerPx * targetPx;
    const NICE = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000,
      50000, 100000, 200000, 250000, 500000];
    let pick = NICE[0];
    for (const v of NICE) if (v <= raw) pick = v;
    const px = Math.max(28, Math.min(180, pick / mPerPx));
    const label = pick >= 1000 ? (pick / 1000) + ' km' : pick + ' m';
    const key = pick + '|' + Math.round(px);
    if (key === SCL_T) return;
    SCL_T = key;
    box.innerHTML = '<div class="sb-txt">' + label + '</div>' +
      '<div class="sb-bar" style="width:' + px.toFixed(0) + 'px"></div>';
  }

  // 两个钩子都挂在 terrain 的 onView 上，拖拽时每帧都会回调
  function onView(v) {
    if (v && typeof v.yaw === 'number') VIEW = v;
    updateNorth();
    updateScale();
  }

  /* ---------- 图层 ---------- */
  async function setLayer(name, terrain) {
    LAYER = name || 'count';
    $$('.lay').forEach((b) => { const on = b.dataset.layer === LAYER; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    // 年份轴只服务于随年份变化的图层：核销记录（累计口径）与植被绿度 NDVI（合成日期）。
    // 土地利用是 2021 静态观测，海拔·等高线是地形本底，都不随年份变化：隐藏。
    const tlOn = LAYER === 'count' || LAYER === 'ndvi';
    $$('.timeline').forEach((t) => { t.hidden = !tlOn; });
    syncTimeline();
    drawLegend();
    if (terrain) {
      await terrain.setLayer(LAYER);
      updateCountyLegend();
    }
    retimePlay();
  }
  function updateCountyLegend() {
    const el = $('#cLegend');
    if (!el || !activeAd) return;
    const m = countyMeta(activeAd);
    const n = m.rs.length;
    const map = {
      count: '本县核销 ' + m.yesN + ' 行·' + m.annCount + ' 份 · 隐患公告 ' + m.hazardN + ' · 事件记录 ' + m.eventN + '（暖阶按' + (CALIBER === 'ann' ? '公告份' : '记录行') + '）',
      ndvi: '植被绿度 NDVI：绿 → 高，褐 → 低；灰为无观测 · ' + ndviNote(),
      landuse: '土地利用：林地/草地/耕地/建设/裸地/水体/湿地 ·（2021 年数据·制图综合概览）',
      elev: '海拔·等高线：淡绿 0 m → 赭红 2200 m；细线 100 m、粗线 500 m'
    };
    el.textContent = m.name + ' · ' + (map[LAYER] || map.count);
  }

  /* ---------- 拍照：把渲染图 + 标题 + 来源合成一张可以直接打印的图 ---------- */
  function composeShot(dataUrl, opt) {
    return new Promise((res) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); res(v); } };
      const timer = setTimeout(() => done(null), 8000);
      const im = new Image();
      im.onload = () => {
        const W = im.width, H = im.height;
        const pad = Math.round(W * 0.045);
        const headH = Math.round(W * 0.135);
        const footH = Math.round(W * 0.085);
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H + headH + footH;
        const g = cv.getContext('2d');
        g.fillStyle = '#f7f5f0'; g.fillRect(0, 0, cv.width, cv.height);
        g.fillStyle = '#14161a';
        g.font = '600 ' + Math.round(W * 0.026) + 'px "Songti SC","Source Han Serif SC",serif';
        g.fillText(opt.title, pad, Math.round(headH * 0.46));
        g.fillStyle = '#4a515c';
        g.font = Math.round(W * 0.0155) + 'px "Songti SC","Source Han Serif SC",serif';
        g.fillText(opt.sub, pad, Math.round(headH * 0.46) + Math.round(W * 0.030));
        g.strokeStyle = '#e2ded4'; g.lineWidth = Math.max(1, Math.round(W / 1200));
        g.beginPath(); g.moveTo(pad, headH - Math.round(W * 0.020)); g.lineTo(W - pad, headH - Math.round(W * 0.020)); g.stroke();
        g.drawImage(im, 0, headH, W, H);
        g.fillStyle = '#818894';
        g.font = Math.round(W * 0.0155) + 'px "Songti SC","Source Han Serif SC",serif';
        g.fillText(opt.foot, pad, H + headH + Math.round(footH * 0.58));
        done(cv.toDataURL('image/png'));
      };
      im.onerror = () => done(null);
      im.src = dataUrl;
    });
  }

  function download(url, name) {
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  async function shot(terrain, meta) {
    if (!terrain) return;
    const url = await composeShot(terrain.snapshot(), meta);
    if (url) download(url, meta.file);
  }

  /* ---------- 记录 ---------- */
  function recsOf(ad, year) {
    let rs = DATA.recs.filter((r) => r.adcode === ad && inTrack(r));
    if (year) rs = rs.filter((r) => { const y = recYear(r); return y == null || y <= year; });
    return rs.sort((a, b) => (b.issued || '').localeCompare(a.issued || ''));
  }

  function rowHtml(r) {
    const y = recYear(r);
    const pend = kindOf(r) === '待核销';
    const pc = pclassOf(r);
    const badge = (pend
        ? (pc === 'hazard' ? '<span class="rbadge rbh">隐患公告</span>' : '<span class="rbadge rbe">事件记录</span>')
        : '') +
      (r.tags && r.tags.length ? '<span class="rbadge">' + r.tags.length + ' 个成因标签' : '');
    const ySuffix = pend ? (pc === 'hazard' ? ' 年公告' : ' 年事件') : ' 年核销';
    return '<li data-id="' + esc(r.id) + '" tabindex="0" role="button">' +
      '<span class="rn">' + esc(r.name) + '</span>' + badge +
      '<span class="rm">' + [r.county, r.town, r.type, y ? y + ySuffix : ''].filter(Boolean).map(esc).join(' · ') + '</span>' +
      '</li>';
  }

  /* ---------- 县名 ---------- */
  function nameOfAd(ad) {
    const c = byAd.get(ad);
    if (c && c.name) return c.name;
    const r = DATA.recs.find((x) => x.adcode === ad && x.county);
    return (r && r.county) || String(ad);
  }

  function countyMeta(ad) {
    const all = DATA.recs.filter((r) => r.adcode === ad);
    const rs = recsOf(ad, activeYear);
    const rsYes = rs.filter((r) => kindOf(r) === '已核销');
    const tagged = rs.filter((r) => r.tags && r.tags.length).length;
    const disposed = rs.filter((r) => r.disposal).length;
    const pps = rs.filter((r) => r.pp && /^\d+$/.test(r.pp)).map((r) => +r.pp);
    const ppSum = pps.reduce((a, b) => a + b, 0);
    const years = rsYes.map((r) => recYear(r)).filter(Boolean);
    // 县页三张图讲的是「销掉的」，只统计已核销轨；份数按 src 去重
    const byYear = {}, byYearAnn = {}, byType = {}, byDisposal = {};
    const annSet = new Set(), annByYear = {};
    for (const r of rsYes) {
      const y = recYear(r);
      if (y) {
        byYear[y] = (byYear[y] || 0) + 1;
        (annByYear[y] = annByYear[y] || new Set()).add(r.src);
      }
      byType[r.type || '未写明'] = (byType[r.type || '未写明'] || 0) + 1;
      const d = (r.disposal && String(r.disposal).trim()) || '公告未写明';
      byDisposal[d] = (byDisposal[d] || 0) + 1;
      annSet.add(r.src);
    }
    for (const y of Object.keys(annByYear)) byYearAnn[y] = annByYear[y].size;
    return { ad, name: nameOfAd(ad), all, rs, rsYes, tagged, disposed, ppSum, ppN: pps.length,
      yesN: rsYes.length,
      hazardN: rs.filter((r) => kindOf(r) === '待核销' && pclassOf(r) === 'hazard').length,
      eventN: rs.filter((r) => kindOf(r) === '待核销' && pclassOf(r) === 'event').length,
      annCount: annSet.size,
      byYear, byYearAnn, byType, byDisposal,
      y0: years.length ? Math.min(...years) : null, y1: years.length ? Math.max(...years) : null };
  }

  /* ---------- 图表 ---------- */
  // 短提示统一放到表头右侧（.fig-hint，无衬线小灰字，与宋体标题区分），
  // 不再画进 SVG 底部——那里单行文字会溢出卡片或挤在左半边。
  function setHint(id, text) {
    const el = $(id); if (!el) return;
    const fig = el.closest('.fig'); if (!fig) return;
    const cap = fig.querySelector('figcaption'); if (!cap) return;
    let h = cap.querySelector('.fig-hint');
    if (!h) { h = document.createElement('i'); h.className = 'fig-hint'; cap.appendChild(h); }
    h.textContent = text || '';
    h.hidden = !text;
  }
  function renderCountyCharts(m) {
    const CH = window.Charts;
    if (!CH) return;
    const box = (sel, html) => { const el = $(sel); if (el) el.innerHTML = html; };
    const n = m.yesN;
    if (!n) {
      const note = '<p class="chempty">本县暂无已核销记录' +
        (m.rs.length ? '（有 ' + m.rs.length + ' 条未见核销的公开记录，见下方列表）' : '') + '。</p>';
      box('#cYear', note); box('#cType', ''); box('#cDisp', '');
      setHint('#cYear', ''); setHint('#cType', ''); setHint('#cDisp', ''); return;
    }
    box('#cYear', CH.countyYear(m.byYear, m.y0 || 2018, 2026, { W: 360, H: 190, narrow: true, byAnn: m.byYearAnn }));
    box('#cType', CH.countyType(m.byType, n));
    box('#cDisp', CH.countyDisposal(m.byDisposal, n));
    setHint('#cYear', '左柱＝记录行 · 绿柱＝公告份');
    setHint('#cType', '共 ' + n + ' 行，按公告写明的类型');
    setHint('#cDisp', '空心条＝公告没写核销条件');
  }

  function renderTopSwitch() {
    const host = $('#chTop'); if (!host) return;
    const cap = host.closest('.fig').querySelector('figcaption'); if (!cap) return;
    let sw = cap.querySelector('.fig-switch');
    if (!sw) { sw = document.createElement('span'); sw.className = 'fig-switch'; cap.appendChild(sw); }
    sw.innerHTML = '<button type="button" data-topmetric="rows" aria-pressed="' + (TOP_METRIC === 'rows') + '" class="' + (TOP_METRIC === 'rows' ? 'on' : '') + '">记录行</button>' +
      '<button type="button" data-topmetric="ann" aria-pressed="' + (TOP_METRIC === 'ann') + '" class="' + (TOP_METRIC === 'ann' ? 'on' : '') + '">公告份</button>';
  }

  function renderProvinceCharts() {
    const CH = window.Charts;
    if (!CH || !STATS) return;
    const box = (sel, html) => { const el = $(sel); if (el) el.innerHTML = html; };
    box('#chYear', CH.yearlyStack(STATS.years, STATS.types));
    box('#chMonth', CH.monthsMonth(STATS.months, STATS.monthUnknown, { aprilNote: STATS.monthPeak ? '3 份占 ' + STATS.monthPeak.aprilTop3Rows + ' 行' : '' }));
    const cal = calMatrix();
    box('#chCal', CH.calendarHeat(cal.rows, {
      note: '色深＝该月公告条数 · 点格查看原始记录' + (cal.unknown ? '（另有 ' + cal.unknown + ' 条未写月份）' : '')
    }));
    box('#chType', CH.barsH(STATS.types.map((x) => ({
      label: x.label, value: x.value, color: CH.TYPE_COLOR[x.label],
      right: x.value + ' 行 · ' + Math.round(x.value / STATS.n * 100) + '%'
    })), { labelW: 64, rowH: 46, bh: 22, fs: 12, padR: 62, tr: 'type', note: '共 ' + STATS.n + ' 行' }));
    box('#chDisposal', CH.barsH(STATS.disposal.map((x) => ({
      label: x.label, value: x.value,
      ghost: x.label === '公告未写明',
      color: x.label === '工程治理' ? CH.C.deep : CH.C.warm,
      right: x.value + ' 行 · ' + Math.round(x.value / STATS.n * 100) + '%'
    })), { labelW: 112, rowH: 64, bh: 26, fs: 12, padR: 62, tr: 'disp',
      note: '「公告未写明」里含 ' + (STATS.disposalUnparsed || 0) + ' 条原文写成数字/坐标的解析残留' }));
    box('#chTop', CH.countyTop(TOP_METRIC === 'ann' ? STATS.counties.rankAnn : STATS.counties.rank, { metric: TOP_METRIC }));
    renderTopSwitch();
    box('#chCity', CH.cityCover(STATS.cities));
    box('#chPp', CH.ppCompare(STATS.ppCompare, {
      H: 410,
      ours: STATS.n, prov: (STATS.province && STATS.province.delistedTotal) || 6308,
      l2: '本站 ' + STATS.pp.withNumber + ' 条给了人数合计 ' + STATS.pp.sum + ' 人；其余 ' + (STATS.n - STATS.pp.withNumber) + ' 条公告没写人数。'
    }));
    box('#chComplete', CH.barsH(STATS.completeness.map((x) => ({
      label: x.label, value: x.pct,
      color: x.pct >= 90 ? CH.C.deep : x.pct >= 50 ? CH.C.warm : CH.C.red,
      right: x.pct + '%'
    })), { labelW: 100, padR: 44, rowH: 42, bh: 20, fs: 12, max: 100, tr: 'field',
      note: '红条＝填写率低于 60% 的三项' }));
    box('#chTags', CH.barsH(STATS.tags.slice(0, 8).map((x) => ({
      label: x.label, value: x.value
    })), { labelW: 122, padR: 40, rowH: 32, bh: 16, fs: 10.5,
      note: '频次前 8 的成因词 · 一条记录可含多词' }));

    // 短提示上表头右侧；两条长口径说明留在通栏 fignote（chCity 静态、chPp 动态）
    setHint('#chYear', '左柱＝记录行 · 绿柱＝公告份数');
    setHint('#chMonth', STATS.monthUnknown ? '另有 ' + STATS.monthUnknown + ' 条公告未写月份' : '');
    setHint('#chCal', '色深＝该月记录行 · 点格查看原始记录' + (cal.unknown ? '（另有 ' + cal.unknown + ' 行未写月份）' : ''));
    setHint('#chType', '共 ' + STATS.n + ' 行记录');
    setHint('#chDisposal', '「公告未写明」里含 ' + (STATS.disposalUnparsed || 0) + ' 条原文写成数字/坐标的解析残留');
    const useAnn = TOP_METRIC === 'ann';
    const rank = useAnn ? STATS.counties.rankAnn : STATS.counties.rank;
    const mv = (c) => (useAnn ? (c.ann || 0) : c.value);
    const top = rank.slice(0, 12);
    const tot = rank.reduce((a, c) => a + mv(c), 0) || 1;
    const cum12 = top.reduce((a, c) => a + mv(c), 0);
    const topSub = $('#topSub');
    if (topSub) topSub.textContent = (useAnn ? '按公告份前 12 名 · 累计占 ' : '按记录行前 12 名 · 累计占 ') +
      Math.round(cum12 / tot * 100) + '%（共 ' + tot + (useAnn ? ' 份）' : ' 行）');
    setHint('#chTop', '');
    setHint('#chCity', '');
    setHint('#chPp', '');
    setHint('#chComplete', '红条＝填写率低于 60% 的三项');
    setHint('#chTags', '频次前 8 的成因词 · 一条记录可含多词');
    const ppN = $('#ppNote');
    if (ppN) ppN.textContent = '两口径范围不同，不作差额推算：本站仅收录公开可查的公告。本站 '
      + STATS.pp.withNumber + ' 条给了人数合计 ' + STATS.pp.sum + ' 人，其余 '
      + (STATS.n - STATS.pp.withNumber) + ' 条公告没写人数。本站仅 ' + STATS.pp.withNumber + ' 条写明人数，样本过小，不做偏倚判断。';
  }

  async function ensureCountyTerrain() {
    if (TC_READY) return TC;
    TC_READY = true;
    try {
      TC = await createTerrainWithRetry($('#cstage'), {
        onPick() {},
        onView(v) { onView(v); }
      });
      const l = $('#cstageLoading'); if (l) l.remove();
      await TC.setLayer(LAYER);
      syncStageTools();
      return TC;
    } catch (err) {
      console.error(err);
      TC_READY = false; TC = null;
      syncStageTools();
      glFail($('#cstageLoading'), 'c');
      return null;
    }
  }

  function syncUrl(ad) {
    try {
      const u = new URL(location.href);
      if (ad) u.searchParams.set('c', ad); else u.searchParams.delete('c');
      history.replaceState(null, '', u.toString());
    } catch (_) {}
  }

  /* ---------- 三级视图切换 ---------- */
  function showView(name) {
    $('#viewProvince').hidden = name !== 'map';
    $('#viewStats').hidden = name !== 'stats';
    $('#viewCounty').hidden = name !== 'county';
    document.body.classList.toggle('in-county', name === 'county');
    $$('.nav a[data-view]').forEach((a) => a.classList.toggle('on', a.dataset.view === name));
    try {
      if (name === 'stats') history.replaceState(null, '', '#stats');
      else if (location.hash === '#stats') history.replaceState(null, '', location.pathname + location.search);
    } catch (_) {}
    if (name === 'stats') {
      if (STATS) renderProvinceCharts();
      else if (auxReady) auxReady.then(() => { if (!$('#viewStats').hidden) renderProvinceCharts(); });
    }
  }

  /* ---------- 县页数据渲染（年份变化时只刷数据，不动相机） ---------- */
  function renderCountyData(m) {
    $('#cMeta').textContent = (activeYear < 2026 ? '截至 ' + activeYear + ' 年 · ' : '') +
      '核销 ' + m.yesN + ' 行·' + m.annCount + ' 份 · 隐患公告 ' + m.hazardN + ' · 事件记录 ' + m.eventN +
      (m.rs.length !== m.all.length ? '（共 ' + m.all.length + ' 条）' : '');
    const arcEl = $('#cArc');
    if (arcEl) {
      const arcs = ARC_BY_AD.get(String(m.ad)) || [];
      arcEl.hidden = !arcs.length;
      arcEl.innerHTML = arcs.length ? '<b>本县深档案</b>' + arcs.map((a) =>
        '<a href="archive.html#arc-' + esc(a.id) + '">' + esc(a.no) + ' ' + esc(a.name) + (a.stat ? ' · ' + esc(a.stat) : '') + '</a>').join('') : '';
    }

    const i = ORDER.findIndex((x) => x.ad === m.ad);
    const prev = i > 0 ? ORDER[i - 1] : null;
    const next = i >= 0 && i < ORDER.length - 1 ? ORDER[i + 1] : null;
    $('#cPager').innerHTML =
      (prev ? '<button class="ghost" data-goto="' + esc(prev.ad) + '">← ' + esc(prev.name) + '</button>' : '<span></span>') +
      (next ? '<button class="ghost" data-goto="' + esc(next.ad) + '">' + esc(next.name) + ' →</button>' : '<span></span>');

    const pop = POP && POP[m.ad];
    $('#cStats').innerHTML = [
      [m.rs.length, '条公开记录（核销 ' + m.yesN + '）'],
      [m.tagged, '条能读出成因（' + pct(m.tagged, m.rs.length) + '）'],
      [m.ppN ? m.ppSum + ' 人' : '—', '公告写明的原威胁人数' + (m.ppN ? '（' + m.ppN + ' 条有数字）' : '')],
      [m.y0 ? m.y0 + '–' + m.y1 : '—', '核销年份跨度'],
      [pop ? (pop.pop / 10000).toFixed(1) + ' 万' : '—', '常住人口（七普 · 2020）',
        pop ? '第七次全国人口普查公报，标准时点 2020-11-01。' + (pop.note || '') : '']
    ].map(([v, k, t]) => '<div class="cs"' + (t ? ' title="' + esc(t) + '"' : '') + '><b>' + esc(v) + '</b><span>' + esc(k) + '</span></div>').join('');

    renderCountyCharts(m);

    $('#cListMeta').textContent = '共 ' + m.rs.length + ' 条，点开看原文';
    $('#cList').innerHTML = m.rs.length ? m.rs.map(rowHtml).join('')
      : '<li style="cursor:default"><span class="rn">没有记录。</span><span class="rm">' +
        '空白仅表示本站未检索到该县的公开记录，不能推定当地无隐患点或未发生核销。' + '</span></li>';
  }

  /* ---------- 县页实时天气 ---------- */
  // 多源自动切换：单一接口在部分网络下不可达（曾整片"暂不可用"），
  // 按 wttr.in → Open-Meteo → met.no 顺序逐个带超时尝试，任一成功即用并缓存。
  // 格点取县境质心；只是生活参考，与灾害判断无关。
  const WMO = { 0: '晴', 1: '基本晴', 2: '多云', 3: '阴', 45: '雾', 48: '冻雾',
    51: '毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
    66: '冻雨', 67: '冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '雷阵雨伴冰雹' };
  const WWO = { 113: '晴', 116: '少云', 119: '多云', 122: '阴', 143: '雾', 248: '雾', 260: '冻雾',
    176: '局部小雨', 263: '毛毛雨', 266: '毛毛雨', 281: '冻毛毛雨', 284: '冻毛毛雨',
    293: '小雨', 296: '小雨', 299: '中雨', 302: '中到大雨', 305: '大雨', 308: '暴雨',
    311: '冻雨', 314: '冻雨', 317: '雨夹雪', 320: '雨夹雪', 323: '小雪', 326: '小雪',
    329: '中雪', 332: '大雪', 335: '暴雪', 338: '大雪', 350: '冰粒', 353: '小阵雨',
    356: '阵雨', 359: '强阵雨', 362: '雨夹雪', 365: '雨夹雪', 368: '阵雪', 371: '阵雪',
    374: '冰雹', 377: '冰雹', 386: '雷阵雨', 389: '雷暴', 392: '雷阵雪', 395: '雷阵雪' };
  const MET_SYM = { clearsky: '晴', fair: '少云', partlycloudy: '多云', cloudy: '阴',
    lightrain: '小雨', rain: '中雨', heavyrain: '大雨', lightrainshowers: '阵雨',
    rainshowers: '阵雨', heavyrainshowers: '强阵雨', lightsnow: '小雪', snow: '中雪',
    heavysnow: '大雪', lightsnowshowers: '阵雪', snowshowers: '阵雪', sleet: '雨夹雪',
    fog: '雾', thunder: '雷阵雨', rainandthunder: '雷阵雨', snowandthunder: '雷阵雪' };
  const metDesc = (sym) => {
    if (!sym) return '—';
    const base = String(sym).replace(/_(day|night|polartwilight)$/, '');
    return MET_SYM[base] || '—';
  };
  const fetchJSON = (url, ms) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    return fetch(url, { signal: ctl.signal }).then((r) => {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).finally(() => clearTimeout(timer));
  };
  const WEATHER_SRC = [
    { name: 'wttr.in',
      url: (c) => 'https://wttr.in/' + c[1] + ',' + c[0] + '?format=j1',
      parse: (j) => { const cu = j.current_condition && j.current_condition[0];
        return cu ? { desc: WWO[cu.weatherCode] || '—', t: +cu.temp_C, f: +cu.FeelsLikeC } : null; } },
    { name: 'Open-Meteo',
      url: (c) => 'https://api.open-meteo.com/v1/forecast?latitude=' + c[1] + '&longitude=' + c[0] +
        '&current=temperature_2m,apparent_temperature,weather_code&timezone=Asia%2FShanghai',
      parse: (j) => { const cu = j.current;
        return cu ? { desc: WMO[cu.weather_code] || '—', t: cu.temperature_2m, f: cu.apparent_temperature } : null; } },
    { name: 'met.no',
      url: (c) => 'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=' + c[1] + '&lon=' + c[0],
      parse: (j) => { const ts = j.properties && j.properties.timeseries && j.properties.timeseries[0];
        if (!ts) return null;
        const d = ts.data.instant.details;
        const sym = ts.data.next_1_hours && ts.data.next_1_hours.summary.symbol_code;
        return { desc: metDesc(sym), t: d.air_temperature, f: d.air_temperature }; } },
  ];
  async function loadWeather(ad) {
    const el = $('#cWeather');
    if (!el) return;
    el.hidden = false;
    el.textContent = '天气加载中…';
    const c = CENTROIDS && CENTROIDS[ad];
    if (!c) { el.hidden = true; return; }
    let w = weatherCache.get(ad);
    if (!w || Date.now() - w.at > 600000) {
      w = null;
      for (const src of WEATHER_SRC) {
        try {
          const cur = src.parse(await fetchJSON(src.url(c), 8000));
          if (cur && isFinite(cur.t)) { w = { at: Date.now(), prov: src.name, cur }; break; }
        } catch (_) { /* 该源不可达，换下一个 */ }
      }
      if (!w) { if (activeAd === ad) el.textContent = '天气暂不可用'; return; }
      weatherCache.set(ad, w);
    }
    if (activeAd !== ad) return;
    const cur = w.cur;
    el.textContent = '现在 ' + cur.desc + ' ' + Math.round(cur.t) + '°C · 体感 ' + Math.round(cur.f) + '°C';
    el.title = w.prov + ' 实时天气（县境质心格点），仅供生活参考，不构成任何灾害判断';
  }

  async function showCountyView(ad) {
    activeAd = ad;
    syncUrl(ad);
    const m = countyMeta(ad);

    showView('county');

    $('#cName').textContent = m.name;
    renderCountyData(m);
    if (CENTROIDS) loadWeather(ad);
    else if (auxReady) auxReady.then(() => { if (activeAd === ad) { renderCountyData(countyMeta(ad)); loadWeather(ad); } });

    window.scrollTo(0, 0);

    const T = await ensureCountyTerrain();
    if (T) {
      T.soloCounty(ad);
      T.paintOne(ad, colorForAd(ad));
      await T.setLayer(LAYER);
    }
    updateCountyLegend();
    onView(T ? T.view : null);
    if (import.meta.env && import.meta.env.DEV) window.__TC = T;
  }

  function backToProvince() {
    closeDrawer();
    activeAd = null;
    syncUrl(null);
    showView('map');
    window.scrollTo({ top: 0, behavior: 'auto' });
    onView(TP ? TP.view : null);
  }

  /* ---------- 搜索 + 联想 ---------- */
  // 联想池：县市区（按记录数降序）→ 有记录县的乡镇 → 隐患点名称。
  // 打一个字就出候选，选中直接进县或直接翻开那一条。
  let AC_POOL = [];
  let acIdx = -1;

  function buildPool() {
    const cnt = new Map();
    DATA.recs.forEach((r) => cnt.set(r.adcode, (cnt.get(r.adcode) || 0) + 1));
    const pool = [];
    for (const [ad, n] of [...cnt.entries()].sort((a, b) => b[1] - a[1])) {
      pool.push({ kind: 'county', ad, label: nameOfAd(ad), meta: n + ' 条' });
    }
    const towns = new Set(), names = [];
    for (const r of DATA.recs) {
      if (r.town) towns.add(r.town + '|' + r.adcode);
      if (r.name) names.push({ kind: 'rec', id: r.id, label: r.name, meta: (r.county || '') + (r.town ? ' · ' + r.town : '') });
    }
    for (const t of towns) {
      const [town, ad] = t.split('|');
      pool.push({ kind: 'county', ad, label: town, meta: nameOfAd(ad) + ' · 乡镇' });
    }
    pool.push(...names);
    AC_POOL = pool;
  }

  function matchPool(q) {
    q = q.trim();
    if (!q) return [];
    const seen = new Set();
    const out = [];
    for (const it of AC_POOL) {
      if (!it.label.includes(q)) continue;
      const key = it.kind + ':' + (it.ad || it.id);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
      if (out.length >= 12) break;
    }
    return out;
  }

  function renderAC(items, q) {
    const box = $('#ac');
    if (!box) return;
    if (!items.length) {
      box.innerHTML = '<div class="ac-empty">没有匹配。只说明公开公告里没有这个名字。</div>';
      box.hidden = false;
      $('#q').setAttribute('aria-expanded', 'true');
      return;
    }
    box.innerHTML = items.map((it, i) => {
      const p = it.label.indexOf(q);
      const hl = p >= 0
        ? esc(it.label.slice(0, p)) + '<em>' + esc(it.label.slice(p, p + q.length)) + '</em>' + esc(it.label.slice(p + q.length))
        : esc(it.label);
      return '<div class="ac-item" role="option" id="ac-opt-' + i + '" aria-selected="false" data-i="' + i + '"><b>' + hl + '</b><span>' + esc(it.meta) + '</span></div>';
    }).join('');
    box.hidden = false;
    acIdx = -1;
    $('#q').removeAttribute('aria-activedescendant');
    $('#q').setAttribute('aria-expanded', 'true');
  }

  function closeAC() {
    const box = $('#ac');
    if (box) box.hidden = true;
    acIdx = -1;
    $('#q').removeAttribute('aria-activedescendant');
    $('#q').setAttribute('aria-expanded', 'false');
  }

  function chooseAC(i) {
    const items = $$('#ac .ac-item');
    const box = $('#ac');
    if (!box || box.hidden) return;
    const el = items[i];
    if (!el) return;
    const q = $('#q').value.trim();
    const list = matchPool(q);
    const it = list[i];
    closeAC();
    if (!it) return;
    if (it.kind === 'county') { $('#q').value = ''; showCountyView(it.ad); }
    else { $('#q').value = ''; openRec(it.id); }
  }

  function search(q) {
    q = (q || '').trim();
    if (!q) { $('#results').hidden = true; return; }
    const hit = DATA.recs.filter((r) =>
      (r.name && r.name.includes(q)) ||
      (r.town && r.town.includes(q)) ||
      (r.county && r.county.includes(q)) ||
      (r.code && r.code.includes(q)));
    const ads = new Set(hit.map((r) => r.adcode));
    if (ads.size === 1 && hit.length) { showCountyView([...ads][0]); return; }
    const cnt = new Map();
    hit.forEach((r) => cnt.set(r.adcode, (cnt.get(r.adcode) || 0) + 1));
    const agg = [...cnt.entries()].sort((a, b) => b[1] - a[1])
      .map(([ad, n]) => '<li class="chipcount" data-county="' + esc(ad) + '"><b>' + esc(nameOfAd(ad)) + '</b><span>' + n + ' 条</span></li>')
      .join('');

    showView('map');
    $('#results').hidden = false;
    $('#resultsTitle').textContent = '「' + q + '」 · ' + hit.length + ' 条' + (cnt.size > 1 ? ' · 分布在 ' + cnt.size + ' 个县' : '');
    $('#resultsSub').innerHTML = cnt.size > 1
      ? '<div class="aggr"><span class="aggr-l">按县</span><ul class="aggr-list">' + agg + '</ul></div>'
      : '';
    $('#rlist').innerHTML = hit.length
      ? hit.slice(0, 200).map(rowHtml).join('')
      : '<li style="cursor:default"><span class="rn">没有找到。</span><span class="rm">这只说明公开公告里没有这个名字，不代表这里没有隐患点。</span></li>';
    if (hit.length) $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------- 各灾种预防指引 ---------- */
  // 通用科普口径：工程 / 生态 / 监测预警三类 + 住户一句提醒。
  // 依据公开防治方案与政府公报科普整理，不是针对本点的治理设计。
  const PREVENT = {
    '滑坡': [
      ['工程', '坡面截排水沟把雨水引走、不让它渗进坡体；抗滑桩、挡墙、锚索支挡坡体；必要时削顶减载、坡脚反压。'],
      ['生态', '坡面植树种草护坡，乔灌草结合、根系固土，减少入渗与坡面冲刷。'],
      ['监测预警', '裂缝、泉水井水突变是最便宜的前兆观测；专业点布位移计与雨量计。汛期巡查屋后坡，接到预警立即转移。'],
      ['住户', '屋后不随意切坡、坡顶不堆载加重、生活污水不往坡面漫排。']],
    '崩塌': [
      ['工程', '清除危岩、主动防护网包裹坡面；坡脚设拦石墙、落石槽或被动防护网兜住落石。'],
      ['生态', '保护陡坡植被，减缓裂隙风化与雨水冲蚀（辅助手段，不能替代支挡）。'],
      ['监测预警', '盯坡顶新裂缝、前缘掉块与小崩小塌；连续降雨与冻融期加密巡查。'],
      ['住户', '陡崖脚不建房、不停留；不在崖下开挖取土。']],
    '泥石流': [
      ['工程', '形成区拦砂坝、谷坊固住泥沙；堆积区排导槽、渡槽把泥石流导离保护对象；截洪工程分水沙。'],
      ['生态', '全流域植树造林，乔灌草滞留降水、稳住了物源就稳住了泥石流的一半。'],
      ['监测预警', '雨量＋泥位监测；短时强降雨就是命令，沟口沟道人员立即转移。'],
      ['住户', '沟道沟口不建房、不弃渣；逃生向沟道两侧山坡垂直跑，绝不顺着沟往下跑。']],
    '塌陷': [
      ['工程', '塌坑与土洞回填夯实、注浆加固覆盖层；采空区回填或强制崩落处理。'],
      ['生态', '塌陷区复垦恢复植被，减少地表水集中入渗。'],
      ['监测预警', '地下水位与地面、建筑物变形监测；严格控制过量抽排地下水。'],
      ['住户', '地面房屋出现环状裂缝、突然下陷，先撤离再报告；不围观塌坑。']]
  };
  PREVENT['地面塌陷'] = PREVENT['塌陷'];
  function preventHtml(r) {
    let key = r.type;
    if (!PREVENT[key]) {
      const n = r.name || '';
      key = /危岩|崩塌/.test(n) ? '崩塌' : /泥石流/.test(n) ? '泥石流' : '滑坡';
    }
    const rows = PREVENT[key];
    if (!rows) return '';
    return '<div class="dsec"><h4>这类灾害怎么预防（通用科普）</h4><ul class="prevlist">' +
      rows.map(([k, v]) => '<li><b>' + k + '</b><span>' + esc(v) + '</span></li>').join('') +
      '</ul><p class="dim prevnote">按公开防治方案与科普材料整理的通用做法，不是针对本点的治理设计；具体工程须由专业机构勘查设计。</p></div>';
  }

  /* ---------- 抽屉 ---------- */
  function openRec(id) {
    const r = DATA.recs.find((x) => x.id === id);
    if (!r) return;
    const y = recYear(r);
    const pend = kindOf(r) === '待核销';
    const pc = pclassOf(r);
    const ySuffix = pend ? (pc === 'hazard' ? ' 年公告' : ' 年事件') : ' 年核销';
    const yNote = (!r.issued && y) ? '（年份按公告 URL 补入）' : '';
    const tags = (r.tags || []).slice(0, 3);
    const itags = tags.length ? [] : (r.itags || []).slice(0, 3);
    const tagList = tags.length ? tags : itags;

    const tagHtml = tagList.length
      ? (itags.length
          ? '<div class="infer-note">原公告中未写出成因。以下成因线索由本人按灾害类型、点名用词与浙江省地质气候背景自行推断，不属于公告内容，仅供参考。</div>'
          : '') +
        '<ul class="tags' + (itags.length ? ' infer' : '') + '">' + tagList.map((t) =>
          '<li style="border-left-color:' + (RANK_COLOR[t.rank - 1] || '#999') + '">' +
            '<div class="tf"><span>' + esc(t.factor) + '</span>' +
            '<span class="tw" title="原文线索直接度：数值越高表示原文对该成因的指向越直接，非概率、非贡献率">线索直接度 ' + esc(t.w) + '</span></div>' +
            '<div class="tw2">' + esc(t.why) + '</div>' +
          '</li>').join('') + '</ul>'
      : '<div class="notag">原公告未载明成因。本栏仅录公告所载内容，不补写理由。</div>';

    // 严重性只做回溯参照：拿公告写明的威胁人数对照国家预案的险情分级，
    // 不评价现在、不预报未来；公告没写人数的记录这一节整个不出现。
    const ppn = /^\d+$/.test(String(r.pp || '')) ? +r.pp : null;
    const sevHtml = ppn == null ? '' :
      '<div class="dsec"><h4>严重性参考（回溯口径）</h4><p class="sevnote">公告写明当时威胁 ' + ppn +
      ' 人。对照《国家突发地质灾害应急预案》的险情分级（受威胁 ≥1000 人特大型、500–1000 人大型、100–500 人中型、&lt;100 人小型），相当于<b>' +
      (ppn >= 1000 ? '特大型' : ppn >= 500 ? '大型' : ppn >= 100 ? '中型' : '小型') +
      '险情</b>。这是拿公告数字做的回溯参照，不是对现在的评价；公告未列伤亡，灾情等级无从谈起。</p></div>';

    $('#drawerBody').innerHTML =
      '<button class="dclose" id="dclose" type="button" aria-label="关闭">×</button>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="dmeta">' + [r.code ? '编号 ' + r.code : '公告未列编号', r.county, r.town, y ? y + ySuffix + yNote : ''].filter(Boolean).map(esc).join(' · ') + '</div>' +
      (pend
        ? '<div class="dpend ' + (pc === 'hazard' ? 'dp-h' : 'dp-e') + '">' +
          (pc === 'hazard'
            ? '隐患公告：政府隐患点 / 危险区 / 责任人公告载明该点现存，但本站未检索到核销公告。这不是行政状态，也不代表该点当前危险。'
            : '事件记录：来自灾害报道、成功避险、治理进展或防治动态等公开材料，记录事件或工作，不是核销公告，更不是「政府未作为」的证据。本站未检索到该点核销公告。') +
          (r.pwhy ? '<span class="dpwhy">归类依据：' + esc(r.pwhy) + '</span>' : '') + '</div>' +
          (r.quote ? '<blockquote class="quote"><p>' + esc(r.quote) + '</p><cite>' + esc(r.srcTitle || '') + '</cite></blockquote>' : '')
        : '') +
      (() => {
        // 公告里有几项就印几项。缺的字段直接不出现，比诚实印一百遍"未标注"更诚实。
        // 规模单位只写在表头里，值常常是裸数字（60 / 1224 / 220），这里补上单位
        const sc = /^[\d.]+$/.test(String(r.scale || '')) ? r.scale + ' m³' : r.scale;
        // 核销条件按全站同一套规则归并；归不进任何一类的说明公告没写清，不把原文残片铺到抽屉里
        const DISP = [[/工程治理/, '工程治理'], [/搬迁|搬治结合/, '避让搬迁'],
          [/应急/, '应急排险治理'], [/地质环境条件改变|自然/, '地质环境条件改变']];
        const hitD = DISP.find(([re]) => re.test(String(r.disposal || '')));
        const disp = hitD ? hitD[1] : (/[\u4e00-\u9fa5]/.test(String(r.disposal || '')) ? r.disposal : '');
        const rows = [
          ['灾害类型', r.type], ['隐患规模', sc],
          /^\d+$/.test(String(r.pp || '')) ? ['原威胁人数', r.pp + ' 人'] : ['威胁对象', r.pp],
          ['核销条件', disp]
        ].filter((x) => x[1] && !/未写|没有|未见|不详|公告均未/.test(String(x[1])));
        return rows.length
          ? '<div class="dsec"><h4>公告写了什么</h4><dl class="kv">' +
              rows.map(([k, v]) => '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>').join('') +
            '</dl></div>'
          : '';
      })() +
      sevHtml +
      preventHtml(r) +
      '<div class="dsec"><h4>成因线索' + (tags.length ? '（按线索直接度排序，最多 3 个）' : itags.length ? '（本人推断 · 按线索直接度排序，最多 3 个）' : '') + '</h4>' + tagHtml +
      (tagList.length ? '<p class="dim" style="font-size:12px;margin:8px 0 0">线索直接度＝原文对该成因的指向有多直接（如名称直接写明「屋后切坡」为高），非灾害概率、非成因贡献率。</p>' : '') + '</div>' +
      (() => { const arcs = ARC_BY_AD.get(String(r.adcode)) || []; return arcs.length
        ? '<div class="dsec darc"><h4>本县深档案</h4><ul>' + arcs.map((a) =>
            '<li><a href="archive.html#arc-' + esc(a.id) + '">' + esc(a.no) + ' ' + esc(a.name) + (a.stat ? ' · ' + esc(a.stat) : '') + '</a></li>').join('') + '</ul></div>'
        : ''; })() +
      '<div class="dsec"><h4>' + (pend ? '材料来源' : '原公告') + '</h4><p class="dsrc">' +
        '<a href="' + esc(r.src) + '" target="_blank" rel="noopener">' + esc(r.srcTitle || r.src) + '</a><br>' +
        '<span class="dim">' + esc(r.src) + '</span></p></div>';

    showDrawer();

    try {
      const u = new URL(location.href);
      u.searchParams.set('r', id);
      history.replaceState(null, '', u.toString());
    } catch (_) {}
  }

  let drawerReturnFocus = null;
  function drawerFocusables() {
    const d = $('#drawer');
    return [...d.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.disabled && el.offsetParent !== null);
  }
  function trapDrawer(e) {
    if (e.key !== 'Tab') return;
    const f = drawerFocusables();
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function showDrawer() {
    const d = $('#drawer');
    if (d.hidden) drawerReturnFocus = document.activeElement;
    d.hidden = false;
    document.body.style.overflow = 'hidden';
    d.removeEventListener('keydown', trapDrawer);
    d.addEventListener('keydown', trapDrawer);
    $('#dclose').focus();
  }
  function closeDrawer() {
    const d = $('#drawer');
    d.removeEventListener('keydown', trapDrawer);
    d.hidden = true;
    document.body.style.overflow = '';
    if (drawerReturnFocus && document.contains(drawerReturnFocus)) { try { drawerReturnFocus.focus(); } catch (_) {} }
    drawerReturnFocus = null;
    try {
      const u = new URL(location.href);
      if (u.searchParams.has('r')) { u.searchParams.delete('r'); history.replaceState(null, '', u.toString()); }
    } catch (_) {}
  }

  /* ---------- 年份 + 逐年播放 ---------- */
  // 拖杆/播放期间只用 L0 小图保证跟手；松手/停播再升清晰度
  let yearFast = false;
  // 植被层的年份是「合成日期」不是累计口径，轴名与读数跟着图层换，避免误读
  function syncTimeline() {
    const ndvi = LAYER === 'ndvi';
    const name = ndvi ? '植被年份' : '核销年份';
    const lp = $('#timelineP label'); if (lp) lp.textContent = name;
    const lc = $('#timelineC label'); if (lc) lc.textContent = name;
    const label = ndvi ? activeYear + ' 年合成'
      : (activeYear >= 2026 ? '截至 2026 年' : '截至 ' + activeYear + ' 年');
    $('#yearOut').textContent = label;
    const co = $('#cyearOut'); if (co) co.textContent = label;
  }
  function applyYear() {
    activeYear = +$('#year').value;
    const cy = $('#cyear'); if (cy) cy.value = activeYear;
    syncTimeline();
    repaint();
    renderStats();
    if (activeAd) {
      // 播放/拖动年份时只刷数据与着色，不重跑 soloCounty（会重置相机、滚回页首）
      const m = countyMeta(activeAd);
      renderCountyData(m);
      if (TC) {
        TC.paintOne(activeAd, colorForAd(activeAd));
        updateCountyLegend();
      }
    }
    if (LAYER === 'ndvi') {
      const fast = yearFast || !!playTimer;
      if (TP && TP.setNdviYear) TP.setNdviYear(activeYear, fast);
      if (TC && TC.setNdviYear) TC.setNdviYear(activeYear, fast);
      drawLegend();
      updateCountyLegend();
    }
    syncPlay();
  }

  // 核销记录 0.5s 一年；植被层合成图更重，放慢到 1.2s 一年，让每帧都画得完。
  // 到 2026 自动停，按钮置灰。手动拖滑杆会打断播放。
  const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.2 6.5v11l9.3-5.5z" fill="currentColor" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/></svg>';
  const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.6 6.5v11M15.4 6.5v11" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/></svg>';
  const playStepMs = () => (LAYER === 'ndvi' ? 1200 : 500);
  function syncPlay() {
    const atEnd = activeYear >= 2026;
    for (const id of ['#playP', '#cPlay']) {
      const b = $(id); if (!b) continue;
      b.innerHTML = playTimer ? PAUSE_ICON : PLAY_ICON;
      b.setAttribute('aria-label', playTimer ? '暂停' : '播放');
      b.disabled = !playTimer && atEnd;
      b.title = b.disabled ? '已到 2026 年' : (playTimer ? '暂停播放' : '从当前年份起，每 ' + (playStepMs() / 1000) + ' 秒前进一年');
    }
  }
  let playSeq = 0;
  function stopPlay() {
    playSeq++;
    if (playTimer) { clearInterval(playTimer); playTimer = null; }
    syncPlay();
    if (!yearFast && LAYER === 'ndvi') {
      if (TP && TP.setNdviYear) TP.setNdviYear(activeYear, false);
      if (TC && TC.setNdviYear) TC.setNdviYear(activeYear, false);
    }
  }
  function tickPlay() {
    if (activeYear >= 2026) { stopPlay(); return; }
    $('#year').value = activeYear + 1;
    applyYear();
    if (activeYear >= 2026) stopPlay();
  }
  async function startPlay() {
    if (activeYear >= 2026 || playTimer) return;
    const seq = ++playSeq;
    // 植被播放先把九年 L0 解码进内存，播放时只换图重绘，不再逐年等网络
    if (LAYER === 'ndvi') {
      const ys = []; for (let y = 2018; y <= 2026; y++) ys.push(y);
      if (TP && TP.preloadNdviLo) await TP.preloadNdviLo(ys);
      if (TC && TC.preloadNdviLo) await TC.preloadNdviLo(ys);
      if (activeYear >= 2026 || playTimer || seq !== playSeq) return;
    }
    if (seq !== playSeq) return;
    playTimer = setInterval(tickPlay, playStepMs());
    syncPlay();
  }
  // 播放中切图层：按新图层的速度重排定时器，不打断当前年份
  function retimePlay() {
    if (!playTimer) return;
    clearInterval(playTimer);
    playTimer = setInterval(tickPlay, playStepMs());
    syncPlay();
  }

  /* ---------- 顶栏 ---------- */
  // 四格跟着年份滑杆走：拖到 2019 就是「截至 2019 年」的累计数，
  // 否则地图在变、数字不动，滑杆像没接上。无年份的记录始终计入（和 countsAt 同规则）。
  function renderStats() {
    const recs = DATA.recs.filter((r) => {
      const y = recYear(r);
      return inTrack(r) && !(y != null && y > activeYear);
    });
    const ads = new Set(recs.map((r) => r.adcode));
    const items = [
      [recs.length, '条' + trackNoun() + '（逐条可查）', 'all'],
      [ads.size, '个县级区划有公开记录', 'all'],
      [recs.filter((r) => kindOf(r) === '已核销' && yearOf(r.issued) != null).length, '条核销公告写明落款年份', 'year'],
      [recs.filter((r) => r.tags && r.tags.length).length, '条能读出成因线索', 'tags']
    ];
    $('#stats').innerHTML = items.map(([v, k, tr]) =>
      '<li data-tr="kpi:' + tr + '" title="点击查看原始记录"><b>' + v + '</b><span>' + esc(k) + '</span></li>').join('');
  }

  /* ---------- 事件 ---------- */
  function bind() {
    const q = $('#q'), ac = $('#ac');

    q.addEventListener('input', () => {
      const v = q.value;
      if (!v.trim()) { closeAC(); $('#results').hidden = true; return; }
      renderAC(matchPool(v), v.trim());
    });
    q.addEventListener('focus', () => { if (q.value.trim()) renderAC(matchPool(q.value), q.value.trim()); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = $$('#ac .ac-item').length;
        if (!n) return;
        acIdx = (acIdx + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        $$('#ac .ac-item').forEach((el, i) => { const on = i === acIdx; el.classList.toggle('on', on); el.setAttribute('aria-selected', on ? 'true' : 'false'); });
        $('#q').setAttribute('aria-activedescendant', 'ac-opt-' + acIdx);
        return;
      }
      if (e.key === 'Escape') { closeAC(); q.blur(); return; }
      if (e.key === 'Enter') { e.preventDefault(); if (acIdx >= 0) chooseAC(acIdx); else { closeAC(); search(q.value); } }
    });

    ac.addEventListener('mousedown', (e) => {
      const it = e.target.closest('.ac-item');
      if (!it) return;
      e.preventDefault();
      chooseAC(+it.dataset.i);
    });

    $('#clearBtn').addEventListener('click', () => {
      $('#q').value = ''; $('#results').hidden = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('#year').addEventListener('input', () => { yearFast = true; stopPlay(); applyYear(); });
    $('#cyear').addEventListener('input', () => { yearFast = true; stopPlay(); $('#year').value = $('#cyear').value; applyYear(); });
    $('#year').addEventListener('change', () => { yearFast = false; applyYear(); });
    $('#cyear').addEventListener('change', () => { yearFast = false; applyYear(); });
    for (const id of ['#playP', '#cPlay']) {
      $(id).addEventListener('click', () => { playTimer ? stopPlay() : startPlay(); });
    }

    $('#resetView').addEventListener('click', () => { if (TP) TP.resetView(); });
    $('#cReset').addEventListener('click', () => { if (TC) TC.resetView(); });
    $('#brandHome').addEventListener('click', (e) => {
      e.preventDefault();
      if (activeAd) backToProvince(); else { showView('map'); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    });
    $('#cBack').addEventListener('click', backToProvince);

    $$('.nav a[data-view]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      if (a.dataset.view === 'map' && activeAd) { backToProvince(); return; }
      showView(a.dataset.view);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }));

    // 两组图层按钮共用一套逻辑
    $$('.lay').forEach((b) => b.addEventListener('click', () => {
      const t = activeAd ? (TC || TP) : TP;
      setLayer(b.dataset.layer, t);
    }));

    const provMeta = () => ({
      title: '浙江省地质灾害隐患点核销档案 · 全省',
      sub: '截至 ' + activeYear + ' 年，共 ' + DATA.recs.filter((r) => { const y = recYear(r); return y == null || y <= activeYear; }).length +
        ' 条公开记录（已核销 ' + DATA.meta.records + ' 行·' + DATA.meta.srcDone + ' 份公告 / 未见核销 ' + DATA.meta.pending + ' 条），分布在 ' + DATA.meta.counties + ' 个县级区划有核销公告',
      foot: '高度为地形（垂直方向放大约 16 倍，不代表真实坡度）· 数据来自浙江省各县（市、区）人民政府公开发布的核销公告 · 生成于 ' + new Date().toLocaleDateString('zh-CN'),
      file: '销号-全省-' + activeYear + '.png'
    });
    $('#shotP').addEventListener('click', () => shot(TP, provMeta()));

    const cMeta = () => {
      const m = countyMeta(activeAd);
      return {
        title: '销号 · ' + m.name,
        sub: (activeYear < 2026 ? '截至 ' + activeYear + ' 年 · ' : '') + '核销 ' + m.yesN + ' 行·' + m.annCount + ' 份 · 隐患公告 ' + m.hazardN + ' · 事件记录 ' + m.eventN + ' · 能读出成因 ' +
          m.tagged + ' 条 · ' + (m.ppN ? '公告写明的原威胁人数合计 ' + m.ppSum + ' 人' : '公告未逐条给出威胁人数'),
        foot: '高度为地形（垂直方向放大约 16 倍，不代表真实坡度）· 数据来自该县（市、区）人民政府公开发布的核销公告 · 生成于 ' + new Date().toLocaleDateString('zh-CN'),
        file: '销号-' + m.name + '.png'
      };
    };
    $('#shotC').addEventListener('click', () => shot(TC, cMeta()));

    // 合并全局点击分发，避免单次点击触发多次 closest 扫描
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!t.closest('.searchwrap')) closeAC();
      if (t.id === 'drawerMask' || t.id === 'dclose') { closeDrawer(); return; }
      const g = t.closest('[data-goto]');
      if (g) { showCountyView(g.dataset.goto); return; }
      const cch = t.closest('[data-county]');
      if (cch) { showCountyView(cch.dataset.county); return; }
      const li = t.closest('[data-id]');
      if (li) { e.preventDefault(); li.focus(); openRec(li.dataset.id); return; }
      const tr = t.closest('[data-tr]');
      if (tr) {
        const i = tr.dataset.tr.indexOf(':');
        const { title, rs } = traceRows(tr.dataset.tr.slice(0, i), tr.dataset.tr.slice(i + 1));
        openTrace(title, rs);
        return;
      }
      const row = t.closest('.tr-row');
      if (row) { openRec(row.dataset.rid); return; }
      const cal = t.closest('[data-cal]');
      if (cal) {
        CALIBER = cal.dataset.cal; drawLegend(); repaint();
        if (activeAd && TC) { TC.paintOne(activeAd, colorForAd(activeAd)); updateCountyLegend(); }
        return;
      }
      const tm = t.closest('[data-topmetric]');
      if (tm) { TOP_METRIC = tm.dataset.topmetric; renderProvinceCharts(); }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#drawer').hidden) { closeDrawer(); return; }
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const li = e.target.closest ? e.target.closest('li[data-id]') : null;
      if (!li) return;
      e.preventDefault(); li.focus(); openRec(li.dataset.id);
    });
  }

  /* ---------- 悬停小窗：预建 O(1) 索引 + HTML 缓存 ---------- */
  const CITY_OF = { 3301: '杭州', 3302: '宁波', 3303: '温州', 3304: '嘉兴', 3305: '湖州', 3306: '绍兴', 3307: '金华', 3308: '衢州', 3309: '舟山', 3310: '台州', 3311: '丽水' };
  const TIP_STATS = new Map();
  let tipEl = null;
  let tipLastKey = '';
  function tip(ad, x, y) {
    if (!ad) { if (tipEl) tipEl.hidden = true; return; }
    const c = byAd.get(ad);
    if (!c || !DATA) return;
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.id = 'tip'; document.body.appendChild(tipEl); }
    const arcs = ARC_BY_AD.get(String(ad)) || [];
    const cacheKey = ad + ':' + arcs.length;
    if (cacheKey !== tipLastKey) {
      tipLastKey = cacheKey;
      const s = TIP_STATS.get(ad) || { ny: 0, na: 0, nh: 0, ne: 0 };
      const city = CITY_OF[String(ad).slice(0, 4)] || '';
      let arcHtml = '';
      if (arcs.length) {
        const show = arcs.slice(0, 2).map((a) => a.no + ' ' + a.name + (a.stat ? ' · ' + a.stat : '')).join('；');
        arcHtml = '<span class="tip-arc">深档案 ' + show + (arcs.length > 2 ? ' 等 ' + arcs.length + ' 条' : '') + '</span>';
      }
      tipEl.innerHTML = '<b>' + esc(c.name) + '</b><span>隶 ' + city + ' 市</span><em>' +
        (s.ny || s.nh || s.ne ? '核销 ' + s.ny + ' 行·' + s.na + ' 份' + (s.nh ? ' · 隐患公告 ' + s.nh : '') + (s.ne ? ' · 事件记录 ' + s.ne : '') : '无公开记录') + '</em>' + arcHtml;
    }
    tipEl.hidden = false;
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    const L = Math.max(8, Math.min(window.innerWidth - w - 8, x + 12));
    const T = Math.max(8, Math.min(window.innerHeight - h - 8, y - h - 10));
    tipEl.style.left = L + 'px'; tipEl.style.top = T + 'px';
  }

  /* ---------- 追溯：统计页每个聚合数字都能点回原始行 ---------- */
  // 归并规则与 bake_stats.mjs 保持同一套口径，客户端复算只用于追溯过滤，不改图上的数
  const monthOf = (s) => { const m = String(s || '').match(/-(\d{2})(?:-|$)/); return m ? +m[1] : 0; };
  const trType = (r) => (r.type === '地面塌陷' ? '塌陷' : (r.type || '未写明'));
  const TR_DISP = [['工程治理', /工程治理|工程治理后核减/], ['避让搬迁', /避让搬迁|搬治结合|搬迁/],
    ['应急排险治理', /应急/], ['地质环境条件改变', /地质环境条件改变|自然/]];
  function trDisp(r) {
    const s = String(r.disposal || '').trim();
    if (!s || /^[\d.]+$/.test(s) || /[°′″]/.test(s)) return '公告未写明';
    for (const [n, re] of TR_DISP) if (re.test(s)) return n;
    return '公告未写明';
  }
  const trPP = (r) => {
    const s = String(r.pp == null ? '' : r.pp).trim();
    if (!/^\d+$/.test(s)) return 'none';
    const n = +s;
    return n >= 100 ? 'ge100' : n >= 30 ? 'b30_100' : 'lt30';
  };
  const TR_FIELD = {
    '有隐患点编号': (r) => !!(r.code && String(r.code).trim()),
    '能定位到年份': (r) => yearOf(r.issued) != null,
    '写明灾害类型': (r) => !!(r.type && String(r.type).trim()),
    '写明核销条件': (r) => trDisp(r) !== '公告未写明',
    '写明威胁人数': (r) => /^\d+$/.test(String(r.pp == null ? '' : r.pp).trim()),
    '能读出成因线索': (r) => !!(r.tags && r.tags.length)
  };
  const PP_LABEL = { ge100: '100 人以上', b30_100: '30–100 人', lt30: '30 人以下', none: '公告未给人数' };
  function calMatrix() {
    const [y0, y1] = (STATS && STATS.yearRange) || [2018, 2026];
    const rows = [];
    let unknown = 0;
    for (let y = y0; y <= y1; y++) rows.push({ year: y, months: Array(12).fill(0) });
    for (const r of DATA.recs) {
      const y = yearOf(r.issued), m = monthOf(r.issued);
      if (y == null || m < 1 || m > 12) { unknown++; continue; }
      const row = rows[y - y0];
      if (row) row.months[m - 1]++;
    }
    return { rows, unknown };
  }
  function traceRows(key, val) {
    let rs = DATA.recs, title = '';
    if (key === 'year') { rs = rs.filter((r) => yearOf(r.issued) === +val); title = val + ' 年核销记录'; }
    else if (key === 'month') { rs = rs.filter((r) => monthOf(r.issued) === +val); title = val + ' 月落款公告'; }
    else if (key === 'cal') {
      const p = val.split('-');
      rs = rs.filter((r) => yearOf(r.issued) === +p[0] && monthOf(r.issued) === +p[1]);
      title = p[0] + ' 年 ' + p[1] + ' 月落款公告';
    }
    else if (key === 'type') { rs = rs.filter((r) => trType(r) === val); title = '灾害类型：' + val; }
    else if (key === 'county') { rs = rs.filter((r) => r.adcode === val); title = nameOfAd(val) + ' 核销记录'; }
    else if (key === 'city') {
      const code = Object.keys(CITY_OF).find((c) => CITY_OF[c] + '市' === val);
      rs = rs.filter((r) => String(r.adcode).slice(0, 4) === code);
      title = val + ' 核销记录';
    }
    else if (key === 'disp') { rs = rs.filter((r) => trDisp(r) === val); title = '核销条件：' + val; }
    else if (key === 'pp') { rs = rs.filter((r) => trPP(r) === val); title = '威胁人数：' + (PP_LABEL[val] || val); }
    else if (key === 'field') { const f = TR_FIELD[val]; rs = f ? rs.filter(f) : []; title = '填写项：' + val; }
    else if (key === 'kpi') {
      rs = rs.filter((r) => { const y = recYear(r); return !(y != null && y > activeYear); });
      if (val === 'year') rs = rs.filter((r) => kindOf(r) === '已核销' && yearOf(r.issued) != null);
      if (val === 'tags') rs = rs.filter((r) => r.tags && r.tags.length);
      title = '截至 ' + activeYear + ' 年累计';
    }
    return { title, rs };
  }
  function openTrace(title, rs) {
    $('#drawerBody').innerHTML =
      '<button class="dclose" id="dclose" type="button" aria-label="关闭">×</button>' +
      '<h2>' + esc(title) + '</h2>' +
      '<div class="dmeta">' + rs.length + ' 条原始记录 · 点任一行看该条公告抽屉</div>' +
      (rs.length
        ? '<ul class="trlist">' + rs.map((r) =>
          '<li><button class="tr-row" type="button" data-rid="' + esc(r.id) + '"><b>' + esc(r.name) + '</b>' +
          '<span>' + esc(r.county) + (r.issued ? ' · ' + esc(r.issued) : '') + '</span>' +
          '<em>' + esc(r.srcTitle || r.src) + '</em></button></li>').join('') + '</ul>'
        : '<p class="dim">该口径下没有原始记录。</p>');
    showDrawer();
  }

  /* ---------- 非首屏辅助数据后台并行加载（不阻塞首屏 WebGL 与检索） ---------- */
  let auxReady = null;
  function startBackground() {
    const dot = $('#bgSync');
    const tasks = [
      fetch('data/archives.json?v=' + DATA_VER.archives).then((r) => r.json()).then((d) => {
        buildArcByAd(d);
        tipLastKey = '';
        if (activeAd) renderCountyData(countyMeta(activeAd));
      }).catch(() => {}),
      fetch('data/stats.json').then((r) => r.json()).then((d) => {
        STATS = d;
        if (!$('#viewStats').hidden) renderProvinceCharts();
      }).catch(() => {}),
      fetch('data/layer-ndvi-years.json?v=' + DATA_VER.ndvi).then((r) => r.json()).then((d) => {
        NDVI_DATES = d || {};
        if (LAYER === 'ndvi') { drawLegend(); updateCountyLegend(); }
      }).catch(() => {}),
      fetch('data/pop.json').then((r) => r.json()).then((d) => {
        POP = d;
        if (activeAd) renderCountyData(countyMeta(activeAd));
      }).catch(() => {}),
      fetch('data/county-centroids.json').then((r) => r.json()).then((d) => {
        CENTROIDS = d;
        if (activeAd) loadWeather(activeAd);
      }).catch(() => {}),
    ];
    let done = 0;
    const tick = () => { if (dot) dot.textContent = '同步中 ' + done + '/' + tasks.length; };
    tick();
    auxReady = Promise.all(tasks.map((p) => p.finally(() => {
      done++; tick();
      if (done === tasks.length && dot) { dot.classList.add('off'); setTimeout(() => dot.remove(), 600); }
    })));
  }

  /* ---------- WebGL 创建 / 降级 / 重试 ---------- */
  async function createTerrainWithRetry(host, opts) {
    const { createTerrain } = await import('./terrain3d.js');
    try {
      return await createTerrain(host, opts);
    } catch (e) {
      await new Promise((r) => setTimeout(r, 700));
      return createTerrain(host, opts);
    }
  }
  function syncStageTools() {
    [['#resetView', !TP], ['#shotP', !TP], ['#cReset', !TC], ['#shotC', !TC]].forEach(([sel, off]) => {
      const b = $(sel); if (!b) return;
      b.disabled = off;
      b.title = off ? '三维地形不可用（无 WebGL 或上下文耗尽），重试成功后恢复' : '';
    });
  }
  function glFail(el, key) {
    if (!el) return;
    syncStageTools();
    const st = key === 'p' ? $('#stage') : null;
    if (st) st.classList.add('glflat');
    el.classList.remove('done');
    el.innerHTML = '<div class="glfail"><b>当前环境无法启动三维地形</b>' +
      '<span>浏览器未提供 WebGL，或显卡上下文已耗尽（多开标签、睡眠唤醒后偶发）。' +
      '记录、统计与深档案不受影响；' + (key === 'p' ? '地图区保留静态示意图（核销记录着色，截至 2026 年）。' : '县页列表与图表照常可用。') + '</span>' +
      '<button class="ghost" type="button">重试</button></div>';
    el.querySelector('button').addEventListener('click', () => {
      el.textContent = key === 'p' ? '三维地形加载中…' : '本县地形加载中…';
      if (key === 'p') { initProvinceTerrain(); return; }
      ensureCountyTerrain().then((T) => {
        if (T && activeAd) {
          T.soloCounty(activeAd);
          T.paintOne(activeAd, colorForAd(activeAd));
          T.setLayer(LAYER);
          updateCountyLegend();
          if (import.meta.env && import.meta.env.DEV) window.__TC = T;
        }
      });
    });
  }
  async function initProvinceTerrain() {
    const l = $('#stageLoading');
    const st = $('#stage');
    syncStageTools();
    try {
      TP = await createTerrainWithRetry(st, {
        onPick(ad) { showCountyView(ad); },
        onView(v) { onView(v); },
        onHover(ad, x, y) { tip(ad, x, y); },
      });
      await TP.setLayer(LAYER);
      if (DATA) repaint();
      onView(TP.view);
      if (st) st.classList.remove('glflat');
      if (l) { l.classList.add('done'); setTimeout(() => l.remove(), 450); }
      if (import.meta.env && import.meta.env.DEV) window.__T = TP;
      syncStageTools();
    } catch (err) {
      console.error(err);
      TP = null;
      syncStageTools();
      glFail(l, 'p');
    }
  }

  /* ---------- 启动：WebGL 引擎与首屏必需 JSON 并行 ---------- */
  async function boot() {
    // 不再等 JSON 返回才启动 WebGL 与 Three.js 模块加载
    initProvinceTerrain();
    try {
      const [recs, idx] = await Promise.all([
        fetch('data/recs.json?v=' + DATA_VER.recs).then((r) => r.json()),
        fetch('data/county-index.json').then((r) => r.json()).catch(() => []),
      ]);
      DATA = recs;
      DATA.counties.forEach((c) => byAd.set(c.adcode, c));
      idx.forEach(([adcode, name]) => { if (!byAd.has(adcode)) byAd.set(adcode, { adcode, name }); });

      const cnt = new Map();
      const cntY = new Map(), cntH = new Map(), cntE = new Map(), annSet = new Map();
      DATA.recs.forEach((r) => {
        const ad = r.adcode;
        cnt.set(ad, (cnt.get(ad) || 0) + 1);
        if (kindOf(r) === '已核销') {
          cntY.set(ad, (cntY.get(ad) || 0) + 1);
          let st = annSet.get(ad); if (!st) { st = new Set(); annSet.set(ad, st); } st.add(r.src);
        } else if (pclassOf(r) === 'hazard') cntH.set(ad, (cntH.get(ad) || 0) + 1);
        else cntE.set(ad, (cntE.get(ad) || 0) + 1);
      });
      ORDER = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([ad]) => ({ ad, name: nameOfAd(ad) }));
      MAXN = Math.max(1, ...cntY.values());
      MAXA = Math.max(1, ...[...annSet.values()].map((x) => x.size));
      MAXH = Math.max(1, ...cntH.values());
      MAXE = Math.max(1, ...cntE.values());
      for (const ad of byAd.keys()) {
        TIP_STATS.set(ad, {
          ny: cntY.get(ad) || 0,
          na: annSet.has(ad) ? annSet.get(ad).size : 0,
          nh: cntH.get(ad) || 0,
          ne: cntE.get(ad) || 0,
        });
      }

      renderStats();
      buildPool();
      drawLegend();
      bind();
      applyYear();
      startBackground();

      const st = $('#stage');
      st.addEventListener('pointerdown', () => tip(null));
      st.addEventListener('wheel', () => tip(null), { passive: true });
      st.addEventListener('pointerleave', () => tip(null));

      if (location.hash === '#stats') showView('stats');

      const qs = new URLSearchParams(location.search);
      const qq = qs.get('q');
      if (qq && qq.trim()) { $('#q').value = qq; search(qq.trim()); }
      const qc = qs.get('c');
      if (qc && (DATA.recs.some((r) => r.adcode === qc) || DATA.counties.some((c) => c.adcode === qc))) { showCountyView(qc); return; }
      const qr = qs.get('r');
      if (qr && DATA.recs.some((r) => r.id === qr)) openRec(qr);
    } catch (err) {
      console.error(err);
      $('#stats').innerHTML = '<li><b>数据加载失败</b><span>请刷新页面重试</span></li>';
      const l = $('#stageLoading');
      if (l) l.textContent = '数据加载失败：' + (err && err.message ? err.message : err);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();