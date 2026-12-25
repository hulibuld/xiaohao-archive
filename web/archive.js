import './clock.js';
import { buildScrollNav } from './scrollnav.js';
import { DATA_VER } from './assets-ver.js';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const ABSENT = /未写|没有|未见|不详|无记录|公告均未|未给出|未提供|缺失/;
const informative = (v) => {
  const s = String(v == null ? '' : v).trim();
  return !!s && !ABSENT.test(s);
};

function arcHtml(a) {
  const factsRows = (a.facts || []).filter((f) => informative(f[1]));
  const facts = factsRows.length ? '<dl class="facts">' + factsRows.map((f) =>
    '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>'
  ).join('') + '</dl>' : '';

  const tl = a.timeline ? '<h4>时间线<em>能查到的每一个节点</em></h4><ul class="tl">' + a.timeline.map((t) =>
    '<li><span class="when">' + esc(t[0]) + '</span>' + esc(t[1]) + '</li>'
  ).join('') + '</ul>' : '';

  const quote = a.quote ? '<h4>' + esc(a.quote.label || '公告原文') + '<em>一字不改</em></h4><blockquote class="quote"><p>' +
    esc(a.quote.text) + '</p><cite>' + esc(a.quote.from) + '</cite></blockquote>' : '';

  const causes = a.causes && a.causes.length
    ? '<h4>成因<em>按证据直接程度排序</em></h4><ul class="causes">' + a.causes.map((c) =>
      '<li class="r' + c.rank + '"><div class="cf"><b>' + esc(c.factor) + '</b>' +
        '<span class="cw">' + esc(c.w) + '</span></div><p class="cq">' + esc(c.why) + '</p></li>'
    ).join('') + '</ul>'
    : '';

  let cols = '';
  if (a.columns) {
    const cs = a.columns.map((col) => ({
      title: col.title,
      items: (col.items || []).filter(informative),
    })).filter((col) => col.items.length);
    if (cs.length) {
      cols = '<div class="cols">' + cs.map((col, i) =>
        '<div class="col ' + (i === 0 ? 'col-can' : 'col-cant') + '"><h5>' + esc(col.title) + '</h5><ul>' +
        col.items.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></div>'
      ).join('') + '</div>';
    }
  }

  const src = '<ul class="arc-src">' + a.src.map((s) => {
    const link = s[2] ? '<a class="u" href="' + esc(s[2]) + '" target="_blank" rel="noopener">' + esc(s[2]) + '</a>' : '';
    return '<li><span class="who">' + esc(s[0]) + '</span>' + esc(s[1]) + link + '</li>';
  }).join('') + '</ul>';

  return '<article class="arc" id="arc-' + esc(a.id) + '">' +
    '<div class="arc-top"><span class="no">' + esc(a.no) + '</span>' +
      '<span class="kicker">' + esc(a.kicker) + '</span>' +
      '<span class="' + (a.kind === '已核销' ? 'tag-yes' : 'tag-no') + '">' + esc(a.kind) + '</span>' +
    '</div>' +
    '<div class="arc-grid">' +
      '<div class="arc-main">' +
        '<h3>' + esc(a.name) + '</h3>' +
        '<p class="place">' + esc(a.place) + '</p>' +
        '<p class="lede">' + esc(a.lede) + '</p>' +
        (facts ? '<h4>材料载明的数字</h4>' + facts : '') +
        quote + tl + causes +
        '<div class="arc-why"><b>收录理由</b><p>' + esc(a.why) + '</p></div>' +
      '</div>' +
      '<aside class="arc-side">' +
        '<div class="bigstat"><b>' + esc(a.stat) + '</b><span>' + esc(a.statLabel) + '</span></div>' +
        cols +
        '<h4 style="margin-top:16px">出处</h4>' + src +
      '</aside>' +
    '</div>' +
  '</article>';
}

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const cnCount = (n) => (n >= 0 && n <= 9 ? CN[n] : String(n));

fetch('data/archives.json?v=' + DATA_VER.archives)
  .then((r) => r.json())
  .then((d) => {
    const label = cnCount(d.items.length);
    document.querySelectorAll('[data-arc-count]').forEach((el) => { el.textContent = label; });
    document.getElementById('arcIdx').innerHTML = d.items.map((a) =>
      '<li><a href="#arc-' + esc(a.id) + '"><span class="n">' + esc(a.no) + '</span>' +
      '<span class="t">' + esc(a.name) + '</span><span class="k">' + esc(a.kicker) + '</span></a></li>'
    ).join('');
    document.getElementById('arcList').innerHTML = d.items.map(arcHtml).join('');
    buildScrollNav(d.items.map((a) => ({ id: 'arc-' + a.id, label: a.no + ' ' + a.name })));
    const h = location.hash;
    if (h) {
      const target = document.getElementById(h.slice(1));
      if (target) setTimeout(() => target.scrollIntoView({ block: 'start' }), 0);
    }
  })
  .catch((e) => {
    document.getElementById('arcList').innerHTML =
      '<p class="dim" style="padding:40px 0">档案加载失败：' + esc(e && e.message ? e.message : e) + '</p>';
  });
