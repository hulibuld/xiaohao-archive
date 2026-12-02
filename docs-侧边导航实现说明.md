# 侧边快速跳转目录（scrollspy 导航轨）实现说明

> 供其他 AI / 开发者参考。本文件描述「销号 · 浙江省地质灾害隐患点核销档案」站点右侧那条竖向目录的实现方式。
> 源码位置：`web/scrollnav.js`（74 行，无依赖）；样式：`web/styles.css` 第 462–479 行。
> 使用页面：`web/archive.html`（深档案）、`web/sources.html`（来源与判断）。

---

## 一、它是什么

页面右缘固定一条竖排的短横线序列。每条短横线对应正文里的一个章节（或一条档案）。

- **默认收起**：只显示横线，不显示文字，不遮挡正文。
- **滚动时高亮**：滚到哪一节，对应的横线变红并加长。
- **悬停展开**：鼠标移上去，整条导航向右展开成标签列表；离光标越远的条目越淡、越短、文字越早截断，形成焦点渐隐。
- **点击跳转**：锚点跳转，`scroll-margin-top` 保证跳过去不被顶栏遮住。
- **宽屏才出现**：`min-width:1100px` 以下整条隐藏，只保留右下角回顶按钮。
- **回顶按钮**：滚动超过 480px 才淡入。

---

## 二、调用方式

`scrollnav.js` 暴露一个全局对象 `ScrollNav`，只有一个方法 `build(items)`。

`items` 是数组，每项 `{ id, label }`：

- `id`：目标元素的 DOM id，同时也是锚点 `href="#<id>"`。
- `label`：展开时显示的文字。

### 静态页面：来源与判断（`sources.html:136`）

章节是写死的 HTML，直接在页面底部调用：

```html
<script src="scrollnav.js?v=2"></script>
<script>
ScrollNav.build([
  { id: 's1', label: '一 · 数据来源' },
  { id: 's2', label: '二 · 本站的判断与口径' },
  { id: 's3', label: '三 · 附件论文' },
  { id: 's4', label: '四 · 条例办法指南' },
  { id: 's5', label: '五 · 编号规则' }
]);
</script>
```

对应的 HTML 里要有 `<section class="srcsec" id="s1">` 等元素。

### 异步渲染：深档案（`archive.html:185`）

`archive.html` 的 12 条档案由 JS 从 `data/archives.json` 拉取后生成，因此必须**等渲染完成再 build**，否则 `getElementById` 找不到目标：

```js
fetch('data/archives.json?v=6').then(r => r.json()).then(d => {
  document.getElementById('arcList').innerHTML = d.items.map(arcHtml).join('');

  if (window.ScrollNav) {
    ScrollNav.build(d.items.map(a => ({
      id: 'arc-' + a.id,              // 与每条 article 的 id 对应
      label: a.no + ' ' + a.name      // 如「01 上岭殿村南侧滑坡」
    })));
  }

  // 补滚：见第五节
});
```

`arcHtml(a)` 里生成的条目容器必须写成 `<article class="arc" id="arc-<a.id>">`，id 规则要和 build 时传入的一致。

---

## 三、DOM 结构

`build()` 不依赖页面里预置的容器，自己创建并追加到 `body`：

```html
<nav class="snav" aria-label="本页章节导航">
  <a href="#s1" data-t="s1"><span>一 · 数据来源</span><i></i></a>
  <a href="#s2" data-t="s2"><span>二 · 本站的判断与口径</span><i></i></a>
  ...
</nav>

<button class="totop" type="button" aria-label="回到页面顶部">↑</button>
```

每条 `<a>` 内部只有两个元素：

- `<i>`：那条短横线本身，宽度与颜色随状态变化。
- `<span>`：展开时才显示的文字，默认 `max-width:0` + `opacity:0`。

---

## 四、三个核心机制

### 1. 滚动高亮（scrollspy）

不用 IntersectionObserver，用最简单的「阈值比较」：

```js
var th = g.innerHeight * 0.35;   // 视口高度 35% 处作为判定线
var act = 0;
for (var i = 0; i < secs.length; i++) {
  if (secs[i] && secs[i].getBoundingClientRect().top <= th) act = i;
}
```

遍历所有章节，凡是**顶部已经越过判定线**的，就记为当前章节；循环结束后 `act` 是最后一个越线的索引，也就是「正在读的那一节」。

判定线取 35% 而不是 0，是因为把判定线放在视口偏上位置，章节刚进入视口下缘时不会立刻被判定为当前，读起来更稳。

高亮只是切换 class：

```js
links[j].classList.toggle('on', j === act);
```

配合 CSS：

```css
.snav a.on i { background: var(--red); width: 24px; }   /* 红色 + 加长 */
```

**性能处理**：滚动事件用 `requestAnimationFrame` 节流，且监听器是 `passive: true`：

```js
var tick = false;
function onScroll() {
  if (!tick) { tick = true; g.requestAnimationFrame(spy); }
}
g.addEventListener('scroll', onScroll, { passive: true });
```

这样一帧最多算一次，滚动不会卡。

### 2. 悬停展开 + 距离渐隐

导航展开时，离光标越远的条目越淡越短。这是靠一个 CSS 自定义属性 `--d`（距离）驱动的：

```js
function setFocus(idx) {
  linkArr.forEach(function (a, j) {
    a.style.setProperty('--d', Math.abs(j - idx));   // 与光标的距离
    a.classList.toggle('focus', j === idx);          // 光标所在那条
  });
}
```

CSS 里所有渐变都用 `calc()` 把这个距离换算成具体值：

```css
/* 展开时：横线宽度 = 24px - 距离×3px，最小 6px */
.snav.open a i {
  width: max(6px, calc(24px - var(--d) * 3px));
  background: #b9b2a2;
}

/* 展开时：文字最大宽度 = 190px - 距离×42px，最小 0 */
.snav.open a span {
  max-width: max(0px, calc(190px - var(--d) * 42px));
  opacity: max(0, calc(1 - var(--d) * .30));
  background: rgba(255,254,251,.96);
  padding: 3px 8px;
  border-radius: 6px;
  box-shadow: 0 3px 12px rgba(20,22,26,.10);
}

/* 光标正对那条：文字给足 210px，完全不动 */
.snav.open a.focus span { max-width: 210px; opacity: 1; color: var(--ink); }
```

好处是：**距离计算在 JS，视觉换算全在 CSS**，JS 只写一个变量，不碰布局属性，避免反复触发重排。

状态切换靠 `mouseenter` / `mouseleave` 加在 `<nav>` 上：

```js
nav.addEventListener('mouseenter', () => nav.classList.add('open'));
nav.addEventListener('mouseleave', collapse);
```

### 3. 默认不遮挡正文

收起状态只显示 16px 宽的短横线，导航整体用 `position:fixed` 贴在右缘：

```css
.snav {
  position: fixed;
  right: 20px;
  top: 50%;
  transform: translateY(-50%);   /* 垂直居中 */
  z-index: 45;
  display: none;                 /* 默认隐藏 */
  flex-direction: column;
  gap: 9px;
  align-items: flex-end;
}

@media (min-width: 1100px) {
  .snav { display: flex; }       /* 只有宽屏才出现 */
  /* 正文右侧留出 56px，横线不贴字 */
  #viewArchive .wrap, .src-wrap { padding-right: 56px; }
}
```

展开时文字浮在正文之上（`background` + `box-shadow`），不会把正文挤走。

---

## 五、配套的三个细节

### 1. `scroll-margin-top`：跳转不被顶栏遮住

顶栏是 `position:fixed` 的，锚点跳转会让目标顶部贴到视口最上缘，被顶栏盖住。解决办法是给目标元素加 `scroll-margin-top`：

```css
.arc, .srcsec { scroll-margin-top: 70px; }   /* ≈ 顶栏高度 + 间距 */
```

这个属性对原生锚点跳转和 `scrollIntoView()` 都生效，是纯 CSS 方案，不需要 JS 算偏移。

### 2. 异步内容要等渲染完再 build

`archive.html` 的条目是 fetch 之后才插入的。如果在 fetch 之前调用 `build()`，`document.getElementById('arc-' + a.id)` 会全部返回 `null`，scrollspy 就永远不动。

正确顺序：**先写 `innerHTML`，再 `ScrollNav.build(...)`**。

### 3. 异步内容下的 hash 补滚

原生锚点跳转在页面加载时就会执行，但那时目标元素还不存在，浏览器会停在页顶。所以在渲染完成后手动补一次：

```js
var h = location.hash;
if (h) {
  var t = document.getElementById(h.slice(1));
  if (t) setTimeout(function () { t.scrollIntoView({ block: 'start' }); }, 0);
}
```

`setTimeout(..., 0)` 是为了让浏览器先完成上一轮布局，再滚。带 `#arc-xxx` 的深链（从县页或记录抽屉点进来）就靠这段生效。

---

## 六、无障碍处理

| 处理 | 做法 |
| --- | --- |
| 语义 | 用 `<nav>` + `aria-label="本页章节导航"`，而不是一堆 `<div>` |
| 回顶按钮 | `<button type="button">` + `aria-label="回到页面顶部"`，不是 `<a href="#">` |
| 键盘可达 | 每条 `<a>` 有 `focus` 监听，聚焦时同样展开导航并设置焦点渐隐 |
| 失焦收起 | `focusout` 时判断 `e.relatedTarget` 是否还在 nav 内，离开才收起 |
| 减少动效 | 检测 `prefers-reduced-motion`，命中时回顶用 `behavior:'auto'` 而不是 `'smooth'` |

```js
var reduced = g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches;
var goTop = function () {
  g.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
};
```

---

## 七、回顶按钮

独立于导航轨，任何时候都在 DOM 里，靠 class 控制显隐：

```js
top.classList.toggle('show', g.scrollY > 480);
```

```css
.totop {
  position: fixed; right: 18px; bottom: 18px; z-index: 46;
  width: 44px; height: 44px; border-radius: 50%;
  opacity: 0; pointer-events: none;          /* 隐藏时不可点 */
  transform: translateY(6px);
  transition: opacity .25s, transform .25s;
}
.totop.show { opacity: 1; pointer-events: auto; transform: none; }
```

用 `pointer-events` 而不是 `display:none`，是为了保留过渡动画。

---

## 八、移植清单

若要在别的项目复用，需要搬四样东西：

1. `scrollnav.js` 整个文件（无依赖，纯 IIFE，挂 `window.ScrollNav`）。
2. `styles.css` 第 462–479 行的 `.snav` / `.totop` 样式，以及第 460 行的 `scroll-margin-top`。
3. 页面里给每个目标元素一个稳定 id。
4. 在目标元素**渲染完成之后**调用 `ScrollNav.build([{id, label}, ...])`。

需要注意的坑：

- **别在 fetch 之前 build**，否则 scrollspy 拿不到元素。
- **id 里的特殊字符要转义**：`build()` 内部对 id 和 label 都做了 HTML 转义（`& < > " '`），但 `href="#..."` 本身仍建议用 ASCII 安全的 id。
- **固定顶栏高度变化时要同步改 `scroll-margin-top`**，否则跳转会遮住标题。
- **窄屏隐藏是断点硬编码**（`min-width:1100px`），换项目要按自己的内容宽度调整，并同步调整正文的 `padding-right`，否则横线会压字。

---

## 九、为什么不用现成库

本站全站无第三方依赖（无框架、无图表库、无 CDN），理由是必须能离线打开、能部署到纯静态托管。这条导航轨只有 74 行，功能单一，引入一个 scrollspy 库不划算。

如果你的项目已经有框架或需要多级目录、滚动进度条、锚点历史管理，再考虑用成熟库（如 `scrollspy` 类实现）。本实现适合「单页少量章节、需要极简无依赖」的场景。
