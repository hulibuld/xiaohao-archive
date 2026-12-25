import './clock.js';
import { buildScrollNav } from './scrollnav.js';
import { DATA_VER } from './assets-ver.js';

buildScrollNav([
  { id: 's1', label: '一 · 数据来源' },
  { id: 's2', label: '二 · 本站的判断与口径' },
  { id: 's3', label: '三 · 附件论文' },
  { id: 's4', label: '四 · 条例办法指南' },
  { id: 's5', label: '五 · 编号规则' },
]);

fetch('data/recs.json?v=' + DATA_VER.recs)
  .then((r) => r.json())
  .then((d) => {
    const m = d.meta;
    const doneSrc = new Set();
    const pendSrc = new Set();
    d.recs.forEach((r) => {
      if (r.kind === '已核销') doneSrc.add(r.src);
      else pendSrc.add(r.src);
    });
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('srcDone', doneSrc.size);
    set('srcPending', pendSrc.size);
    set('taggedPct', Math.round((m.tagged / m.records) * 100) + '%');
    set('covN', m.counties);
    set('inferN', m.inferred || 0);
    set('blankN', m.blank || 0);
  })
  .catch(() => {});
