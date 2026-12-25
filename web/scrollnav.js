/* scrollnav.js —— 右侧固定导航轨（scrollspy）＋回顶按钮。
 * 深档案 / 来源与判断共用：build([{id,label}]) 生成导航并支持 dispose 清理。 */
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

let activeDispose = null;

export function buildScrollNav(items) {
  if (activeDispose) activeDispose();

  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nav = document.createElement('nav');
  nav.className = 'snav';
  nav.setAttribute('aria-label', '本页章节导航');
  nav.innerHTML = items.map((it) =>
    '<a href="#' + esc(it.id) + '" data-t="' + esc(it.id) + '"><span>' + esc(it.label) + '</span><i></i></a>'
  ).join('');
  document.body.appendChild(nav);

  const top = document.createElement('button');
  top.className = 'totop';
  top.type = 'button';
  top.textContent = '↑';
  top.setAttribute('aria-label', '回到页面顶部');
  document.body.appendChild(top);

  const links = nav.querySelectorAll('a');
  const linkArr = Array.from(links);
  const secs = items.map((it) => document.getElementById(it.id));
  const goTop = () => window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  top.addEventListener('click', goTop);

  function setFocus(idx) {
    linkArr.forEach((a, j) => {
      a.style.setProperty('--d', Math.abs(j - idx));
      a.classList.toggle('focus', j === idx);
    });
  }
  function collapse() {
    nav.classList.remove('open');
    linkArr.forEach((a) => {
      a.classList.remove('focus');
      a.style.setProperty('--d', 0);
    });
  }
  nav.addEventListener('mouseenter', () => nav.classList.add('open'));
  nav.addEventListener('mouseleave', collapse);
  linkArr.forEach((a, idx) => {
    a.addEventListener('mouseenter', () => setFocus(idx));
    a.addEventListener('focus', () => { nav.classList.add('open'); setFocus(idx); });
  });
  nav.addEventListener('focusout', (e) => {
    if (!nav.contains(e.relatedTarget)) collapse();
  });

  let tick = false;
  let rafId = 0;
  function spy() {
    tick = false;
    rafId = 0;
    const th = window.innerHeight * 0.35;
    let act = 0;
    for (let i = 0; i < secs.length; i++) {
      if (secs[i] && secs[i].getBoundingClientRect().top <= th) act = i;
    }
    for (let j = 0; j < links.length; j++) links[j].classList.toggle('on', j === act);
    top.classList.toggle('show', window.scrollY > 480);
  }
  function onScroll() {
    if (!tick) {
      tick = true;
      rafId = window.requestAnimationFrame(spy);
    }
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  spy();

  activeDispose = () => {
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    nav.remove();
    top.remove();
    activeDispose = null;
  };
  return activeDispose;
}

window.ScrollNav = { build: buildScrollNav };
