/* 顶栏实时时钟：时分秒大字 + 年月日小字，三页共用。
 * 缓存 DOM 节点并在页面隐藏时暂停定时器，避免后台无意义唤醒。 */
const pad = (n) => (n < 10 ? '0' + n : String(n));

export function initClock() {
  const b = document.getElementById('clock');
  const d = document.getElementById('clockDate');
  if (!b || !d) return;

  let timer = 0;
  const tick = () => {
    const t = new Date();
    b.textContent = pad(t.getHours()) + ':' + pad(t.getMinutes()) + ':' + pad(t.getSeconds());
    d.textContent = t.getFullYear() + ' 年 ' + (t.getMonth() + 1) + ' 月 ' + t.getDate() + ' 日';
  };
  const start = () => {
    if (timer) return;
    tick();
    timer = window.setInterval(tick, 1000);
  };
  const stop = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = 0;
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  if (!document.hidden) start();
  else tick();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initClock, { once: true });
} else {
  initClock();
}
