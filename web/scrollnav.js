/* scrollnav.js —— 右侧固定导航轨（scrollspy）＋回顶按钮。
 * 深档案 / 来源与判断共用：build([{id,label}]) 生成导航，滚动时高亮当前章节，
 * 点击平滑跳转。窄屏隐藏导航轨，只留右下回顶按钮。 */
(function (g) {
  'use strict';
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var reduced = g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function build(items) {
    var nav = document.createElement('nav');
    nav.className = 'snav';
    nav.setAttribute('aria-label', '本页章节导航');
    nav.innerHTML = items.map(function (it) {
      return '<a href="#' + esc(it.id) + '" data-t="' + esc(it.id) + '"><span>' + esc(it.label) + '</span><i></i></a>';
    }).join('');
    document.body.appendChild(nav);

    var top = document.createElement('button');
    top.className = 'totop';
    top.type = 'button';
    top.textContent = '↑';
    top.setAttribute('aria-label', '回到页面顶部');
    document.body.appendChild(top);

    var links = nav.querySelectorAll('a');
    var linkArr = [].slice.call(links);
    var secs = items.map(function (it) { return document.getElementById(it.id); });
    var goTop = function () { g.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); };
    top.addEventListener('click', goTop);

    // 悬停展开：当前词条全文，上下按距离依次淡化、变短内收
    function setFocus(idx) {
      linkArr.forEach(function (a, j) {
        a.style.setProperty('--d', Math.abs(j - idx));
        a.classList.toggle('focus', j === idx);
      });
    }
    function collapse() {
      nav.classList.remove('open');
      linkArr.forEach(function (a) { a.classList.remove('focus'); a.style.setProperty('--d', 0); });
    }
    nav.addEventListener('mouseenter', function () { nav.classList.add('open'); });
    nav.addEventListener('mouseleave', collapse);
    linkArr.forEach(function (a, idx) {
      a.addEventListener('mouseenter', function () { setFocus(idx); });
      a.addEventListener('focus', function () { nav.classList.add('open'); setFocus(idx); });
    });
    nav.addEventListener('focusout', function (e) {
      if (!nav.contains(e.relatedTarget)) collapse();
    });

    var tick = false;
    function spy() {
      tick = false;
      var th = g.innerHeight * 0.35, act = 0;
      for (var i = 0; i < secs.length; i++) {
        if (secs[i] && secs[i].getBoundingClientRect().top <= th) act = i;
      }
      for (var j = 0; j < links.length; j++) links[j].classList.toggle('on', j === act);
      top.classList.toggle('show', g.scrollY > 480);
    }
    function onScroll() {
      if (!tick) { tick = true; g.requestAnimationFrame(spy); }
    }
    g.addEventListener('scroll', onScroll, { passive: true });
    g.addEventListener('resize', onScroll);
    spy();
  }

  g.ScrollNav = { build: build };
})(window);