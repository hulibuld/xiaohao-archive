/* 顶栏实时时钟：时分秒大字 + 年月日小字，三页共用 */
(function () {
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function tick() {
    var b = document.getElementById('clock');
    var d = document.getElementById('clockDate');
    if (!b || !d) return;
    var t = new Date();
    b.textContent = pad(t.getHours()) + ':' + pad(t.getMinutes()) + ':' + pad(t.getSeconds());
    d.textContent = t.getFullYear() + ' 年 ' + (t.getMonth() + 1) + ' 月 ' + t.getDate() + ' 日';
  }
  tick();
  setInterval(tick, 1000);
})();