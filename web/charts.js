/* charts.js —— 自绘 SVG 图表（无依赖、无 CDN）
 * 为什么不用图表库：整站要能部署到 Qoder Sites、也要能离线打开，
 * 引一个 CDN 就等于多一个打不开的理由。而且默认图表库的观感是"后台看板"，
 * 跟这套宋体＋印章红的档案气质不搭。
 *
 * 约定：每张图固定 viewBox，width:100% 由 CSS 缩放，不测量 DOM、不监听 resize，
 * 所以同一份字符串在省页、县页、打印、截图里长得一模一样。
 * 数字全部来自 data/stats.json（bake_stats.mjs 烘好），这里只负责画，不重算口径。
 */
(function (global) {
  'use strict';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // 类型配色：滑坡最深（浙江主体）、崩塌其次、泥石流改用冷蓝拉开色相，
  // 其余/塌陷用中性灰。与地图的暖色阶同族，不打架。
  const TYPE_COLOR = {
    '滑坡': '#9d5228', '崩塌': '#c07f45', '泥石流': '#2c6fa8',
    '其他': '#a89f8d', '塌陷': '#6b6257', '未写明': '#cfc9bb'
  };
  const C = {
    paper: '#f7f5f0',
    ink: '#14161a', ink2: '#4a515c', ink3: '#818894',
    line: '#e2ded4', axis: '#b9b3a4',
    warm: '#c07f45', deep: '#9d5228', red: '#c0392b',
    blue: '#2c6fa8', ann: '#2f7d4f', ghost: '#ddd7c9'
  };

  const t = (x, y, s, o) => {
    o = o || {};
    return '<text x="' + x + '" y="' + y + '"' +
      (o.a ? ' text-anchor="' + o.a + '"' : '') +
      ' class="ct' + (o.b ? ' ct-b' : '') + (o.d ? ' ct-d' : '') + '"' +
      (o.s ? ' font-size="' + o.s + '"' : '') +
      (o.f ? ' fill="' + o.f + '"' : '') + '>' + esc(s) + '</text>';
  };
  const line = (x1, y1, x2, y2, c, w, dash) =>
    '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + (c || C.line) +
    '" stroke-width="' + (w || 1) + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/>';
  const rect = (x, y, w, h, f, o) => {
    o = o || {};
    return '<rect x="' + x + '" y="' + y + '" width="' + Math.max(0, w) + '" height="' + Math.max(0, h) + '"' +
      ' fill="' + f + '"' + (o.op ? ' fill-opacity="' + o.op + '"' : '') +
      (o.stroke ? ' stroke="' + o.stroke + '" stroke-width="' + (o.sw || 1) + '"' : '') + '/>';
  };
  const wrap = (w, h, inner, cls) =>
    '<svg class="ch' + (cls ? ' ' + cls : '') + '" viewBox="0 0 ' + w + ' ' + h + '" ' +
    'preserveAspectRatio="xMidYMid meet" role="img" aria-hidden="true">' + inner + '</svg>';

  // 图例：横排一行，CJK 按 11 单位估宽（够用，不需要真实测量）
  function legend(items, x, y) {
    let cx = x, out = '';
    for (const it of items) {
      const hollow = it.hollow;
      out += '<rect x="' + cx + '" y="' + (y - 7) + '" width="9" height="9" fill="' +
        (hollow ? 'none' : it.color) + '"' + (hollow ? ' stroke="' + it.color + '" stroke-width="1.2"' : '') + '/>';
      out += t(cx + 13, y + 1, it.label, { s: 11, f: C.ink2 });
      cx += 13 + it.label.length * 11.5 + 14;
    }
    return out;
  }

  // 百分比轴：步长只从 5/10/20/25/50 里挑，且网格线控制在 3–6 条。
  // 之前按 nice() 走，78.6% 会算出 16 这种步长，轴上一排 65/60/55… 挤成糊。
  function nicePct(max) {
    for (const st of [5, 10, 20, 25, 50]) {
      const ticks = Math.ceil(max / st);
      if (ticks >= 3 && ticks <= 6) return [ticks * st, st];
    }
    return [100, 25];
  }

  // 好刻度：把最大值抬到 1/2/5 档，返回 [niceMax, step]
  function nice(max) {
    if (max <= 10) return [Math.ceil(max / 2) * 2, Math.max(1, Math.ceil(max / 5))];
    const mag = Math.pow(10, Math.floor(Math.log10(max)));
    for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
      const v = m * mag;
      if (v >= max) return [v, v / 5];
    }
    return [10 * mag, 2 * mag];
  }

  /* ================= 省页 1：逐年核销（行堆叠 ＋ 公告份双序列） ================= */
  // 暖柱＝记录行（按类型堆叠），绿柱＝公告份数，共用同一数量轴。
  // 为什么并排两根：2023 与 2024 都是 28 行，看似持平，实际 4 份 vs 17 份——
  // 只画行数会把「一份长表」和「逐次公告」抹平，份数柱把这个差别直接画出来。
  function yearlyStack(years, types, opt) {
    opt = opt || {};
    const W = 520, H = 306, padL = 38, padR = 12, padT = 46, padB = 56;
    const pw = W - padL - padR, ph = H - padT - padB;
    const max = Math.max(1, ...years.map((y) => Math.max(y.total, y.ann || 0)));
    const [nm, step] = nice(max);
    const slot = pw / years.length;
    const bw1 = slot * 0.40, bw2 = slot * 0.20, gap = 2;
    const pairW = bw1 + gap + bw2;
    let s = '';
    for (let v = 0; v <= nm + 0.01; v += step) {
      const y = padT + ph - (v / nm) * ph;
      s += line(padL, y, padL + pw, y, v === 0 ? C.axis : C.line, 1);
      s += t(padL - 6, y + 3.5, Math.round(v), { a: 'end', s: 10.5, f: C.ink3 });
    }
    years.forEach((row, i) => {
      const x0 = padL + slot * i + (slot - pairW) / 2;
      const ann = row.ann || 0;
      s += '<g data-tr="year:' + row.year + '">';
      let acc = 0;
      for (const ty of types) {
        const v = row.byType[ty.label] || 0;
        if (!v) continue;
        const h = (v / nm) * ph;
        const y = padT + ph - (acc / nm) * ph - h;
        s += rect(x0, y, bw1, h, TYPE_COLOR[ty.label] || C.ghost);
        acc += v;
      }
      if (row.total) s += t(x0 + bw1 / 2, padT + ph - (acc / nm) * ph - 6, row.total, { a: 'middle', s: 10.5, b: true, f: C.ink });
      const xa = x0 + bw1 + gap, ha = (ann / nm) * ph;
      if (ann) {
        s += rect(xa, padT + ph - ha, bw2, ha, C.ann, { op: 0.85 });
        s += t(xa + bw2 / 2, padT + ph - ha - 6, ann, { a: 'middle', s: 10, b: true, f: C.ann });
      }
      s += t(x0 + pairW / 2, padT + ph + 15, row.year, { a: 'middle', s: 10, f: C.ink3 });
      s += '</g>';
    });
    s += legend(types.filter((x) => x.value).map((x) => ({ label: x.label, color: TYPE_COLOR[x.label] || C.ghost }))
      .concat([{ label: '公告份数', color: C.ann }]), padL, 16);
    s += t(W - padR, 33, '左柱＝记录行 · 绿柱＝公告份', { a: 'end', s: 9.5, f: C.ink3 });
    return wrap(W, H, s);
  }

  /* ================= 省页 2：月度节奏（行 ＋ 公告份双序列） ================= */
  // 左柱＝落款该月的记录行（≥20 行用红），右绿柱＝该月落款的公告份数。
  // 4 月 60 行里 49 行来自 3 份公告（批量披露的假峰），12 月 50 行出自 18 份才是真峰；
  // 旧版「汛前排查 / 年终汇总」的因果批注已删——行数峰不等于行政节点，份数才看得出覆盖面。
  function monthsMonth(list, unknown, opt) {
    opt = opt || {};
    const W = 520, H = 306, padL = 38, padR = 12, padT = 46, padB = 56;
    const pw = W - padL - padR, ph = H - padT - padB;
    const max = Math.max(1, ...list.map((x) => Math.max(x.value, x.ann || 0)));
    const [nm, step] = nice(max);
    const slot = pw / 12;
    const bw1 = slot * 0.40, bw2 = slot * 0.20, gap = 1.5;
    const pairW = bw1 + gap + bw2;
    let s = '';
    for (let v = 0; v <= nm + 0.01; v += step) {
      const y = padT + ph - (v / nm) * ph;
      s += line(padL, y, padL + pw, y, v === 0 ? C.axis : C.line, 1);
      s += t(padL - 6, y + 3.5, Math.round(v), { a: 'end', s: 10.5, f: C.ink3 });
    }
    list.forEach((row, i) => {
      const x0 = padL + slot * i + (slot - pairW) / 2;
      const h = (row.value / nm) * ph;
      const hot = row.value >= 20;
      const ann = row.ann || 0;
      s += '<g data-tr="month:' + row.m + '">';
      s += rect(x0, padT + ph - h, bw1, h, hot ? C.red : C.warm, { op: hot ? 0.92 : 0.72 });
      if (row.value) s += t(x0 + bw1 / 2, padT + ph - h - 6, row.value, { a: 'middle', s: 10, b: true, f: hot ? C.red : C.ink2 });
      const xa = x0 + bw1 + gap, ha = (ann / nm) * ph;
      if (ann) {
        s += rect(xa, padT + ph - ha, bw2, ha, C.ann, { op: 0.85 });
        s += t(xa + bw2 / 2, padT + ph - ha - 6, ann, { a: 'middle', s: 9.5, b: true, f: C.ann });
      }
      s += t(x0 + pairW / 2, padT + ph + 15, row.m + '月', { a: 'middle', s: 10, f: C.ink3 });
      s += '</g>';
    });
    if (opt.aprilNote) s += t(padL + slot * 3 + slot / 2, padT - 20, opt.aprilNote, { a: 'middle', s: 9.5, f: C.red });
    s += t(W - padR, 33, '左柱＝记录行（红≥20）· 绿柱＝公告份', { a: 'end', s: 9.5, f: C.ink3 });
    return wrap(W, H, s);
  }

  /* ================= 横向条形（核销条件 / 完整度 / 市级覆盖共用） ================= */
  function barsH(rows, opt) {
    opt = opt || {};
    // 省页 520（两列布局，卡片约 500px 宽，几乎 1:1）；
    // 县页卡片只有约 330px，仍用 520 会把 11px 字缩到 7px 读不出来，所以传 W=360。
    const W = opt.W || 520, labelW = opt.labelW || 112, padR = opt.padR || 52;
    const rowH = opt.rowH || 32, padT = opt.padT || 12, padB = opt.padB || 26;
    const H = padT + rows.length * rowH + padB;
    const pw = W - labelW - padR;
    // 字号按画布宽度等比放大：wide 卡片（跨两列）用 W=1040，字才不会在小视口里缩成蚂蚁、
    // 在大屏上又被拉到 22px。
    const FS = opt.fs || (W > 700 ? 15 : 11);
    const max = opt.max || Math.max(1, ...rows.map((r) => r.value));
    let s = '';
    rows.forEach((r, i) => {
      const y = padT + i * rowH;
      const bh = opt.bh || 15;
      if (opt.tr) s += '<g data-tr="' + esc(opt.tr + ':' + (opt.trVals ? opt.trVals[i] : r.label)) + '">';
      s += t(labelW - 12, y + bh - 2, r.label, { a: 'end', s: FS, f: C.ink2 });
      // 底槽：让"0"也能看出这一行存在
      s += rect(labelW, y, pw, bh, C.line, { op: 0.55 });
      if (r.ghost) {
        // 「公告未写明」不是一类，是缺；用描边空心条区分
        s += rect(labelW, y, pw * (r.value / max), bh, 'none', { stroke: C.ink3, sw: 1 });
        s += rect(labelW, y, pw * (r.value / max), bh, C.ghost, { op: 0.35 });
      } else {
        s += rect(labelW, y, pw * (r.value / max), bh, r.color || C.warm, { op: r.op == null ? 0.85 : r.op });
      }
      s += t(labelW + pw + 10, y + bh - 2, r.right != null ? r.right : r.value, { s: FS, b: true, f: C.ink });
      if (opt.tr) s += '</g>';
    });
    return wrap(W, H, s, 'ch-h');
  }

  /* ================= 省页：县级 TOP（行 / 份 双口径可切换） ================= */
  // 地图回答"在哪里"，这张图回答"多集中"。但行数集中≠核销频繁：
  // 文成 17 行只有 1 份公告、余杭 22 行只有 2 份；按份数排，淳安/磐安/缙云/婺城/浦江各 3 份居前。
  // 每行同时印「N 行·M 份」，表头右侧可切换按行或按份排序与着色。
  function countyTop(rank, opt) {
    opt = opt || {};
    const metric = opt.metric === 'ann' ? 'ann' : 'rows';
    const mv = (c) => (metric === 'ann' ? (c.ann || 0) : c.value);
    const top = rank.slice(0, opt.n || 12);
    const max = Math.max(1, ...top.map(mv));
    const total = rank.reduce((a, c) => a + mv(c), 0) || 1;
    const cum = [];
    let acc = 0;
    for (const c of top) { acc += mv(c); cum.push(acc); }
    const rows = top.map((c, i) => {
      const pct = Math.round(cum[i] / total * 100);
      const right = metric === 'ann'
        ? (c.ann || 0) + ' 份·' + c.value + ' 行·累计 ' + pct + '%'
        : c.value + ' 行·' + (c.ann || 0) + ' 份·累计 ' + pct + '%';
      return {
        label: c.name.replace(/(土家族|畲族|自治县)/g, ''),
        value: mv(c),
        color: metric === 'ann' ? C.ann : C.warm,
        right
      };
    });
    return barsH(rows, { W: 520, labelW: 92, padR: 122, rowH: 27, bh: 13,
      tr: 'county', trVals: top.map((c) => c.adcode) });
  }

  /* ================= 省页 5：市级覆盖（双条：有公告 / 全部） ================= */
  function cityCover(cities) {
    const W = 520, labelW = 76, padR = 74, padT = 34, rowH = 32, padB = 24;
    const H = padT + cities.length * rowH + padB;
    const pw = W - labelW - padR;
    const max = Math.max(1, ...cities.map((c) => c.countyTotal));
    let s = legend([{ label: '有公开公告的县', color: C.warm }, { label: '该市全部县区', color: C.ghost }], labelW, 16);
    cities.forEach((c, i) => {
      const y = padT + i * rowH;
      s += '<g data-tr="city:' + esc(c.city) + '">';
      s += t(labelW - 10, y + 14, c.city.replace('市', ''), { a: 'end', s: 11, f: C.ink2 });
      s += rect(labelW, y, pw * (c.countyTotal / max), 8, C.ghost);            // 全部
      s += rect(labelW, y + 10, pw * (c.counties / max), 8, C.warm, { op: 0.9 }); // 有公告
      s += t(labelW + pw + 8, y + 13, c.counties + ' / ' + c.countyTotal + ' 县', { s: 10.5, f: C.ink2 });
      s += '</g>';
    });
    return wrap(W, H, s, 'ch-h');
  }

  /* ================= 省页 6：人数分档，本站 vs 省厅全量 ================= */
  function ppCompare(rows, opt) {
    opt = opt || {};
    const W = 520, H = opt.H || 252, padL = 42, padT = 56, padB = 62, padR = 12;
    const pw = W - padL - padR, ph = H - padT - padB;
    const gw = pw / rows.length, bw = Math.min(34, gw * 0.26);
    const max = Math.max(1, ...rows.map((r) => Math.max(r.oursPct, r.provPct)));
    const [nm, step] = nicePct(max);
    let s = legend([{ label: '本站在册（' + (opt.ours || '本站') + ' 条）', color: C.deep }, { label: '省厅口径（' + (opt.prov || 6308) + ' 处）', hollow: true, color: C.blue }], padL, 18);
    for (let v = 0; v <= nm + 0.01; v += step) {
      const y = padT + ph - (v / nm) * ph;
      s += line(padL, y, padL + pw, y, v === 0 ? C.axis : C.line, 1);
      s += t(padL - 7, y + 3.5, Math.round(v) + '%', { a: 'end', s: 10, f: C.ink3 });
    }
    rows.forEach((r, i) => {
      const cx = padL + gw * i + gw / 2;
      const h1 = (r.oursPct / nm) * ph, h2 = (r.provPct / nm) * ph;
      s += '<g data-tr="pp:' + esc(r.key) + '">';
      s += rect(cx - bw - 3, padT + ph - h1, bw, h1, C.deep, { op: 0.88 });
      s += rect(cx + 3, padT + ph - h2, bw, h2, 'none', { stroke: C.blue, sw: 1.4 });
      // 满格柱（78.6%）的标签会顶出画布上沿，钳到 padT 之上一点
      const ty1 = Math.max(padT - 8, padT + ph - h1 - 5);
      const ty2 = Math.max(padT - 8, padT + ph - h2 - 5);
      s += t(cx - bw / 2 - 3, ty1, r.oursPct + '%', { a: 'middle', s: 10.5, b: true, f: C.deep });
      s += t(cx + bw / 2 + 3, ty2, r.provPct + '%', { a: 'middle', s: 10.5, b: true, f: C.blue });
      s += t(cx, padT + ph + 15, r.label, { a: 'middle', s: 10.5, f: C.ink2 });
      s += '</g>';
    });
    return wrap(W, H, s);
  }

  /* ================= 县页：逐年 / 类型 / 核销条件 ================= */
  function countyYear(byYear, y0, y1, opt) {
    opt = opt || {};
    const byAnn = opt.byAnn || {};
    const ys = [];
    for (let y = y0; y <= y1; y++) ys.push({ year: y, value: byYear[y] || 0, ann: byAnn[y] || 0 });
    const W = opt.W || 520, H = opt.H || 200, padL = 30, padR = 10, padT = 20, padB = 28;
    const pw = W - padL - padR, ph = H - padT - padB;
    const max = Math.max(1, ...ys.map((x) => Math.max(x.value, x.ann)));
    const [nm, step] = nice(max);
    const slot = pw / ys.length;
    const bw1 = slot * 0.40, bw2 = slot * 0.18, gap = 1.5;
    const pairW = bw1 + gap + bw2;
    let s = '';
    for (let v = 0; v <= nm + 0.01; v += step) {
      const y = padT + ph - (v / nm) * ph;
      s += line(padL, y, padL + pw, y, v === 0 ? C.axis : C.line, 1);
      s += t(padL - 6, y + 3.5, Math.round(v), { a: 'end', s: 10.5, f: C.ink3 });
    }
    ys.forEach((row, i) => {
      const x0 = padL + slot * i + (slot - pairW) / 2;
      const h = (row.value / nm) * ph;
      if (h > 0) {
        s += rect(x0, padT + ph - h, bw1, h, C.warm, { op: 0.85 });
        s += t(x0 + bw1 / 2, padT + ph - h - 5, row.value, { a: 'middle', s: 10.5, b: true, f: C.ink });
      }
      const ha = (row.ann / nm) * ph;
      if (ha > 0) {
        const xa = x0 + bw1 + gap;
        s += rect(xa, padT + ph - ha, bw2, ha, C.ann, { op: 0.85 });
        s += t(xa + bw2 / 2, padT + ph - ha - 5, row.ann, { a: 'middle', s: 9, b: true, f: C.ann });
      }
      const showLbl = !opt.narrow
        || (row.year - y0) % 3 === 0
        || row.year === y1
        || i === 0;
      if (showLbl) s += t(x0 + pairW / 2, padT + ph + 15, String(row.year), { a: 'middle', s: 10, f: C.ink3 });
    });
    return wrap(W, H, s);
  }

  // 县页两张条形图：窄卡片版。右侧只留「N 条」，百分比挪到条内右端，
  // 否则 330px 宽的卡片里「25 条 · 98%」会顶到标签上。
  function countyType(byType, total) {
    const order = ['滑坡', '崩塌', '泥石流', '其他', '塌陷'];
    const rows = order.filter((k) => byType[k]).map((k) => ({
      label: k, value: byType[k], color: TYPE_COLOR[k],
      right: byType[k] + ' 条'
    }));
    return barsH(rows, { W: 360, labelW: 46, padR: 44, rowH: 30, note: '共 ' + total + ' 条，按公告写明的类型' });
  }

  function countyDisposal(byDisposal, total) {
    const order = ['工程治理', '应急排险治理', '避让搬迁', '地质环境条件改变', '公告未写明'];
    // 县页的 disposal 是原始字符串（没走 bake 的归并），先把脏值折进来
    const fold = (k) => {
      if (/工程治理|工程治理后核减/.test(k)) return '工程治理';
      if (/避让搬迁|搬治结合|搬迁/.test(k)) return '避让搬迁';
      if (/应急/.test(k)) return '应急排险治理';
      if (/地质环境条件改变|自然/.test(k)) return '地质环境条件改变';
      if (/^[\d.]+$/.test(k) || /[°′″]/.test(k)) return '公告未写明';
      return '公告未写明';
    };
    const agg = {};
    for (const [k, v] of Object.entries(byDisposal)) {
      const key = fold(k);
      agg[key] = (agg[key] || 0) + v;
    }
    // 整县一条都没写核销条件：画一根"25 条未写明"的满条等于什么也没说，
    // 改成一句结论。这类县不是少数（181 条里 79 条如此）。
    if (!Object.keys(agg).some((k) => k !== '公告未写明')) {
      return '<p class="chempty">本县 ' + total + ' 条公告均未载明核销条件。<br>' +
        '<span>公开文件不足以核查本县各点的核销条件与方式。</span></p>';
    }
    const rows = order.filter((k) => agg[k]).map((k) => ({
      label: k, value: agg[k],
      ghost: k === '公告未写明',
      color: k === '工程治理' ? C.deep : C.warm,
      right: agg[k] + ' 条'
    }));
    return barsH(rows, { W: 360, labelW: 86, padR: 44, rowH: 30, note: '空心条＝公告没写核销条件' });
  }

  /* ================= 省页 3：灾害类型构成（环形） ================= */
  // 用环形不用饼：中心空出来放总数，比在图例里找一个数字省一次眼球移动。
  // 塌陷只有 2 条，扇区不到 1%，靠图例里的数字读，不靠面积读。
  function donut(items, opt) {
    opt = opt || {};
    const W = 520, H = 236;
    const cx = 118, cy = 112, R = 78, r = 48;
    const total = items.reduce((a, b) => a + b.value, 0) || 1;
    let s = '', a0 = -Math.PI / 2;
    for (const it of items) {
      const frac = it.value / total;
      const a1 = a0 + frac * Math.PI * 2;
      if (frac > 0) {
        const big = frac > 0.5 ? 1 : 0;
        const p = (rad, a) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
        const [x0, y0] = p(R, a0), [x1, y1] = p(R, a1);
        const [x2, y2] = p(r, a1), [x3, y3] = p(r, a0);
        // 只有一个类型时 arc 退化，直接画整环
        const d = frac >= 0.9999
          ? 'M ' + (cx - R) + ' ' + cy + ' a ' + R + ' ' + R + ' 0 1 0 ' + (2 * R) + ' 0 a ' + R + ' ' + R + ' 0 1 0 ' + (-2 * R) + ' 0 Z' +
            ' M ' + (cx - r) + ' ' + cy + ' a ' + r + ' ' + r + ' 0 1 1 ' + (2 * r) + ' 0 a ' + r + ' ' + r + ' 0 1 1 ' + (-2 * r) + ' 0 Z'
          : 'M ' + x0.toFixed(2) + ' ' + y0.toFixed(2) +
            ' A ' + R + ' ' + R + ' 0 ' + big + ' 1 ' + x1.toFixed(2) + ' ' + y1.toFixed(2) +
            ' L ' + x2.toFixed(2) + ' ' + y2.toFixed(2) +
            ' A ' + r + ' ' + r + ' 0 ' + big + ' 0 ' + x3.toFixed(2) + ' ' + y3.toFixed(2) + ' Z';
        s += '<path data-tr="type:' + esc(it.label) + '" d="' + d + '" fill="' + (TYPE_COLOR[it.label] || C.ghost) + '"' +
          ' fill-rule="evenodd" stroke="' + C.paper + '" stroke-width="1.2"/>';
      }
      a0 = a1;
    }
    s += t(cx, cy - 2, total, { a: 'middle', s: 22, b: true, f: C.ink });
    s += t(cx, cy + 15, '条记录', { a: 'middle', s: 10.5, f: C.ink3 });

    // 右侧图例表：色块 + 类型 + 条数 + 占比
    const lx = 236;
    let ly = 52;
    for (const it of items) {
      const p = Math.round(it.value / total * 1000) / 10;
      s += '<g data-tr="type:' + esc(it.label) + '">';
      s += rect(lx, ly - 8, 10, 10, TYPE_COLOR[it.label] || C.ghost);
      s += t(lx + 17, ly + 1, it.label, { s: 12, f: C.ink2 });
      s += t(W - 12, ly + 1, it.value + ' 条', { a: 'end', s: 12, b: true, f: C.ink });
      s += t(W - 62, ly + 1, p + '%', { a: 'end', s: 11, f: C.ink3 });
      s += '</g>';
      ly += 27;
    }
    return wrap(W, H, s);
  }

  /* ================= 省页：公告落款月份日历（年×月热力） ================= */
  // 回溯统计：每格＝该年该月落款的公告条数。点格追到原始记录（data-tr 交给 app.js）。
  function calendarHeat(rows, opt) {
    opt = opt || {};
    const W = 520, labelW = 44, padR = 10, padT = 26, rowH = 24, padB = 26;
    const H = padT + rows.length * rowH + padB;
    const cw = (W - labelW - padR) / 12;
    const max = Math.max(1, ...rows.map((r) => Math.max(...r.months)));
    const mix = (a, b, f) => 'rgb(' + a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',') + ')';
    const LO = [238, 232, 219], HI = [157, 82, 40];
    let s = '';
    for (let m = 0; m < 12; m++) s += t(labelW + cw * m + cw / 2, padT - 9, (m + 1) + '月', { a: 'middle', s: 9.5, f: C.ink3 });
    rows.forEach((row, i) => {
      const y = padT + i * rowH;
      s += t(labelW - 8, y + 15, row.year, { a: 'end', s: 10, f: C.ink2 });
      row.months.forEach((v, m) => {
        const x = labelW + cw * m;
        const f = v / max;
        s += '<g data-tr="cal:' + row.year + '-' + (m + 1) + '">';
        s += rect(x + 1, y + 2, cw - 2, rowH - 4, v ? mix(LO, HI, f) : C.line, { op: v ? 1 : 0.35 });
        if (v) s += t(x + cw / 2, y + 15, v, { a: 'middle', s: 9.5, b: true, f: f > 0.55 ? '#fffefb' : C.ink });
        s += '</g>';
      });
    });
    return wrap(W, H, s, 'ch-cal');
  }

  global.Charts = {
    yearlyStack, monthsMonth, barsH, cityCover, ppCompare, countyTop, nicePct, donut,
    countyYear, countyType, countyDisposal, calendarHeat,
    TYPE_COLOR, C
  };
})(window);