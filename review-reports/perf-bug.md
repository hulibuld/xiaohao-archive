# perf-bug 审查报告（首页加载链路 / 3D 纹理 / 交互 bug）

## Summary

审查范围：web/index.html、web/app.js、web/terrain3d.js、web/charts.js、web/styles.css、web/clock.js、web/scrollnav.js，共 4274 行源码、3318 非空行。目标是定位 169MB 站点体积与首屏加载时间的主要来源，并寻找可复现 bug。

结论：体积和加载时间的核心不是 JS/CSS。七个目标源码未压缩合计约 159,555 字符（非空行 3318），文本资源 gzip/Brotli 后通常只有几十 KB。真正的大头来自运行时把已压缩图像解码成未压缩 TypedArray/Canvas：省级纹理基图 36MB（terrain3d.js:238-247）、县级 detail 单张约 145MB RGBA（terrain3d.js:607-663）、县级 NDVI 瓦片整幅 Canvas getImageData 约 151MB（terrain3d.js:372-389），并且多个图层争抢同一张 36MB RGBA 纹理（terrain3d.js:219-247）。首屏还并行预载 10 张 NDVI WebP 和 6 个 JSON（app.js:1297-1332、app.js:1413-1423），但 WebGL 初始化要等 6 个 JSON 全部完成（app.js:1449-1456），3D 模块也在这之后才动态 import（app.js:1341-1348、app.js:1388-1410）。同时 WebGL 检测用的临时 canvas 立刻 loseContext（app.js:1334-1339），可能污染浏览器上下文额度；WebGL 失败后的兜底只是文字卡片加背景图（app.js:1363-1387、styles.css:85-91）。

---

## 一、加载性能根因

### 1. 首屏 WebGL 启动被 JSON 串行化，动态 import 太晚

- app.js:1416-1423 用 Promise.all 同时拉取 6 个 JSON：recs、county-index、stats、layer-ndvi-years、pop、county-centroids。app.js:1449-1456 在全部完成后才调用 initProvinceTerrain()。initProvinceTerrain 内部 app.js:1388-1410 先 webglOK()，再 createTerrainWithRetry()，后者 app.js:1341-1348 才 import('./terrain3d.js?v=57')。
- 结果：3D 引擎（vendor/three.module.js + terrain3d.js）的网络下载、解析、编译、WebGL 初始化全部排在 6 个 JSON 之后。即使 JSON 请求很快，用户仍要经历 JSON 往返、动态 import 往返、shader 编译的串行首屏。
- index.html:288-290 只把 clock.js、charts.js、app.js 放在 body 末尾，没有 modulepreload 指向 terrain3d.js 或 vendor/three.module.js，也没有首屏 3D 的静态骨架图。styles.css:85-89 只有渐变背景和一个 .stage.glflat 背景图类，而这个类只在 WebGL 失败时才添加。

### 2. 运行时像素缓冲远超源素材体积，是 169MB 的主要来源

量化对照（只按代码中的 TypedArray/Canvas 尺寸计算，不含 PNG/WebP 原文件体积）：

   缓冲                              证据                              尺寸计算          峰值
   省图纹理 RGBA                     terrain3d.js:18-21,238-247        3072²×4           约 36MB
   county-index alpha               terrain3d.js:59-72                3072²×1           约 9MB
   省图 prep E0/SH22/SH11/GRAD       terrain3d.js:92-131              1536²×4×4         约 36MB
   省图 BORDER                       terrain3d.js:92-131              3072²×1           约 9MB
   县级 E0/SH22/SH11/GRAD            terrain3d.js:607-663             3072²×4×4         约 144MB
   县级 BORDER/CI                    terrain3d.js:607-663             3072²×1×2         约 18MB
   县级 detail RGBA DataTexture      terrain3d.js:607-663             3072²×4           约 36MB
   NDVI tile RGBA                    terrain3d.js:372-389             6144²×4           约 151MB
   土地利用 class                    terrain3d.js:431-454             6144²×1           约 36MB

仅省图常驻纹理、县级 detail、NDVI 瓦片、土地利用组合峰值就约 36+144+18+36+151+36 = 421MB，还未计入 shader、geometry、quadtree 等。源图已经是有损压缩，但代码把解码结果放大成 6144² RGBA 常驻，画质收益与内存代价不成比例。

### 3. 首屏并行预载 10 张 NDVI 图，但当前视图只用 1 张

- app.js:1308-1318 非 lite 模式预载 2018–2026 共 9 张 layer-ndvi-y-lo.webp，再预载当前年 layer-ndvi-y-mid.webp。app.js:1328-1331 还对所有剩余 jobs 调度后台加载。
- terrain3d.js:353-359 的 L0 只解码到 512，terrain3d.js:361-369 的 L1 只解码到 1536，但 app.js:1308-1318 一次把 10 张图都请求下来。首屏画面只需要当前年、当前 LOD；其余年份是播放时才可能用到。
- app.js:246-250 切到 NDVI 层时也预载 9 年 L0。app.js:1004-1014 播放前先 await preloadNdviLo(ys) 拉齐 9 年。首屏并发把带宽和解码主线程占满，反而拖慢 WebGL 首帧。

### 4. NDVI/地形纹理的 LOD 与缓存策略：L0/L1 有界，L2 每切一次重建 151MB

- terrain3d.js:6-8 的通用 CACHE 只缓存异步 Promise，没有失效或优先级。terrain3d.js:341-370 的 L0/L1 有 ndviLoMem、ndviMidMem，L1 最多保留 2 年（terrain3d.js:368-370），这是有界缓存。
- L2 瓦片路径 terrain3d.js:372-390 每次新建 6144² canvas 并 getImageData，返回约 151MB RGBA。setNdviYear 在 want=2 时（terrain3d.js:397-429，县级 solo）调用它。CACHE 会缓存 Promise，但 NDVI_S 只引用一份，切换年份或县时会重新走 ndviLoadTiles 并重建 151MB 缓冲。
- terrain3d.js:372-389 的 Promise.all(tiles.map(...)) 没有限制：ndvi-tiles-y.json 列出多少相交瓦片就同时发多少 new Image() 请求。移动端容易瞬间打满连接数和内存，尤其 6144² canvas 与多张图片解码同时发生。

### 5. 主渲染循环无节流

- terrain3d.js:1305-1310 的 loop() 无条件 requestAnimationFrame(loop) 与 renderer.render。app.js:925-945 打开抽屉只锁 body.overflow，app.js:475-480 用 hidden 切换视图。hidden 视图中的 WebGL canvas 不会由浏览器自动暂停，仍持续渲染并占用 GPU/CPU。
- WebGL 上下文丢失时（terrain3d.js:187-194）只加 CSS 提示，没有 cancelAnimationFrame。恢复后也没有重建 geometry/texture 的逻辑，只是继续 renderer.render。

### 6. 源码体积不是主因，但仍可小幅瘦身

- index.html 11594 字符，app.js 42145，terrain3d.js 45076，charts.js 19668，styles.css 37811，clock.js 495，scrollnav.js 2766，合计约 159,555 字符（未压缩）。
- 这些是文本，gzip/Brotli 后通常几十 KB，远小于图像缓冲区。优先处理第 2/3/4 点。

### 7. 缓存/版本字符串分散，存在陈旧缓存与重复缓存风险

- 证据：入口资源各自带独立版本参数：styles.css?v=42（index.html:8）、clock.js?v=1 / charts.js?v=19 / app.js?v=73（index.html:288-290）；app.js 动态 import terrain3d.js?v=57（app.js:1341-1348）；NDVI 预载使用 layer-ndvi-y-lo.webp?v=8 与 y-mid.webp?v=8（app.js:1309-1317）；terrain3d.js 内部又分别使用 county-index.png?v=3（terrain3d.js:59-72）、layer-ndvi-y-lo.webp?v=8（terrain3d.js:353-360）、ndvi-tiles-y.json?v=2 与瓦片 ?v=8（terrain3d.js:372-389）、layer-landuse.webp?v=2（terrain3d.js:431-454）、water-mask.png?v=1（terrain3d.js:465-482）、surround.png?v=3（terrain3d.js:812-850）。
- 影响：版本号分散在 HTML、app.js、terrain3d.js 多处，且各资产版本不一致，容易出现“改了数据但忘记 bump 对应 ?v=”而读到旧缓存；反过来，只要任意 URL 的查询串不同，terrain3d.js:6-8 的 CACHE Map 与浏览器 HTTP cache 都会把它当新资源，造成重复下载和重复解码。
- 可量化：当前首屏同一年份 NDVI L0 至少有两个入口会拼 URL（app.js:1309-1317 与 terrain3d.js:353-360），如果参数稍有不一致，就会把同一 512 解码图缓存两份；L2 瓦片则可能在 6144² RGBA（约 151MB）之外再叠一份。
- 建议：把所有 ?v= 收敛到单一 assetsVersion 常量；数据版本变更时统一 bump；对同一 URL 实行单一缓存 key，禁止在 app.js 与 terrain3d.js 重复拼接相同资源 URL。

---

## 二、真 bug

### P0-1 WebGL 检测制造一次性上下文并立即丢失，可能让后续真实 WebGL 初始化失败

- 证据：app.js:1334-1339 的 webglOK() 创建临时 canvas、取 webgl2/webgl 后立即 loseContext()；app.js:1388-1410 之后才创建真实 renderer。
- 影响：浏览器（尤其 iOS Safari / Android WebView）对活跃 WebGL context 数量有限制，强制丢失是高风险探测。短时间内创建并丢失 context 可能触发限流，真实 createTerrain 抛错后进入 glFail。
- 复现：在 iOS Safari / 低内存 Android Chrome 打开首页，观察 stageLoading 是否被替换为 glfail。若发生，说明探测与真实初始化冲突。
- 验证：DevTools Console 监听 webglcontextcreationerror、webglcontextlost，看是否在真实 renderer 前出现临时 canvas 的丢失事件。

### P0-2 WebGL 初始化失败无静态图兜底，首屏体验断崖

- 证据：index.html:54-57 的 stage 初始只有 stageLoading；styles.css:85-89 的 .stage.glflat 背景是静态降级，但只在 app.js:1363-1387 的 glFail 里添加，而且 glFail 是文字卡片而非立即可见图像。app.js:1388-1410 一旦 webglOK=false 或 createTerrain 抛错，直接跳 glFail。
- 影响：无 WebGL、WebGL context 达到上限、GPU 被禁用时首屏地图完全不可用，只剩错误卡片，与作品展示目标不符。
- 该问题与性能相关：低配设备更容易走到这条路径。

### P1-1 图片下载失败会让截图/长图功能永久悬挂

- 证据：app.js:267-295 的 composeShot() 对每个 new Image() 只设置 onload（app.js:274-289），没有 onerror；app.js:297-306 的 download/shot 依赖它。
- 影响：任一素材 404/CDN 失败（例如 surround.png、layer-ndvi-*.webp、brand-ink.png）都不会 reject/resolve，按钮点击后无反应且没有错误提示。
- 复现：DevTools Network 设置 Block request URL 为某张图片，点击导出长图/截图，观察 Promise 悬挂。

### P1-2 年份播放有取消旧 timer 的竞态窗口

- 证据：app.js:947-1033 的 startPlay() 创建 setInterval（app.js:1017），retimePlay() 只清 st.timer 并按当前速度重启（app.js:1023-1033）。但 startPlay() 自身 app.js:1004-1014 先 await preloadNdviLo(ys)，异步完成前如果 retimePlay 或再次点击播放，可能创建多个 interval。
- app.js:1096-1098 的 play 按钮同时绑定 input 和 change，是两条事件路径。
- 影响：年份快速滚动、内存和 NDVI 请求重复；clearInterval 只针对 st.timer 最后一个，早期 interval 可能泄漏。
- 复现：快速点击播放/暂停 5 次，观察年份跳变速度是否翻倍。

### P1-3 showCountyView 在非 NDVI 图层下也触发重量级 detail 构建

- 证据：app.js:637-660 的 showCountyView(ad) 设置 activeAd、renderCountyData，loadWeather(ad) 未 await，await ensureCountyTerrain 后调用 T.soloCounty(ad)、T.paintOne、await T.setLayer(LAYER)。terrain3d.js:1192-1231 的 soloCounty 立即 buildDetail(adcode)，terrain3d.js:607-663 构造 DT=3072 的高程/阴影/坡度 Float32Array 与 detail RGBA。
- 影响：人口、公告、待核销图层下进入县页也承担 180MB+ 计算与分配。若目标是保持大致画质，这是最高 ROI 的降级点。
- 说明：立体 detail 是地形质感所需，但可以按设备分级或延后构建。

### P1-4 搜索唯一命中时先渲染全省再跳县页，造成无意义重绘

- 证据：app.js:772-783 的 search()：当 hit.length 且 ads.size===1 时，先 showView('map')（app.js:779），执行 renderResults/renderStats/repaint 后再 showCountyView(ad)（app.js:781-783）。
- 影响：唯一命中会先做一次全省 repaint，再进县页 buildDetail，叠加卡顿。若同时发生 NDVI L2 瓦片加载 151MB，掉帧更明显。
- 复现：搜索一个唯一县名，Performance 录制查看 repaint 是否在进入县页前被调用一次。

### P1-5 三个 document click 监听器对同一点击重复扫描，tip 悬停每次线性 filter 全量记录

- 证据：app.js:1142-1150、app.js:1153-1163、app.js:1165-1174 是三个并列的 document.addEventListener('click', ...)。app.js:1190-1214 的 tip(ad,x,y) 每次 hover 执行 DATA.recs.filter 并重建 innerHTML。
- 影响：每次点击都做 3 次目标扫描；hover 时对所有记录做线性查找并频繁重建 DOM。在 WebGL 连续渲染时会放大交互延迟。
- 另：app.js:1038-1052 的 renderStats 每次重算 filter；app.js:1429-1447 已建索引，统计卡片可直接从索引计算。

### P2-1 charts.js 的 C.paper 缺失，环形图描边依赖 fallback

- 证据：charts.js:22-27 的 C 对象没有 paper 字段；charts.js:394 使用 C.paper || '#f7f5f0'。
- 影响：不会崩溃，但视觉依赖硬编码 fallback，且 styles.css:3 单独定义 --paper:#f7f5f0。主题调整时两处会失同步。
- 复现：搜索 C.paper，确认 C 中不存在；观察环形图扇区间描边固定为 fallback。

### P2-2 clock.js 每次 getElementById 且永久 setInterval

- 证据：clock.js:1-14 的 tick() 每次 getElementById('clockTime'/'clockDate')（clock.js:3-9），setInterval(tick,1000)（clock.js:12-13）。
- 影响：每秒两次 DOM 查询，页面隐藏时仍运行。当前首页只加载一次，暂无叠加泄漏，但缺少 visibility 处理。

### P2-3 scrollnav.js 全局监听无 dispose

- 证据：scrollnav.js:56-70 的 spy() 使用 rAF throttle，g.addEventListener('scroll', onScroll, {passive:true}) 与 resize，没有 dispose。
- 影响：当前首页不引用它（index.html:288-290 只加载 clock/charts/app），但 archive/sources 页共用；若未来 SPA 化或重复 include，监听器会叠加。

---

## 三、界面粗糙点

1. 首屏 WebGL 兜底太弱：index.html:54-57 只有 stageLoading；app.js:1363-1387 的 glFail 是居中文字卡片；styles.css:89 虽有 .stage.glflat 背景图，但 WebGL 失败时未作为先显示图像再提示的主视觉。低配设备第一眼只有加载或错误文案。
2. 加载指示过于隐晦：styles.css:441-445 的 bgSync 是右下角 11px 小字，stage-loading 透明度淡出（styles.css:444-445），用户难以判断 6 个 JSON、10 张图片、shader 编译的进度。
3. 县页立体 detail 是重量级功能但没有渐进呈现：terrain3d.js:607-663 一次性构造 DT=3072 的整套 Float32Array，app.js:637-660 在 await ensureCountyTerrain 后才 showCountyView，过渡期间没有低清县地形先显示。
4. 图表字体依赖本地字体且字号偏小：styles.css:12 指定 Songti SC 等，styles.css:275 的 .ch .ct 仅 10.5px；charts.js:182 虽对宽卡放大字号，但窄卡和手机上仍偏小。charts.js:394 的 fallback 描边色与 --paper 分离，主题微调时容易出现脏边。
5. 移动端地图舞台高度仍偏大：styles.css:86 桌面 height clamp(520px,70vh,820px)，styles.css:407 移动端 clamp(340px,50vh,460px)。对 WebGL 与大纹理设备，首屏超过 50vh 会加剧发热耗电；降高度会改变构图，需要视觉复核。
6. 舞台工具与比例尺可能重叠：styles.css:95-100 的 stagetools 在 left:14px/bottom:12px，stagehint 居中 bottom:12px，styles.css:124 的 scalewrap 在 right:14px/bottom:12px。窄屏 styles.css:105 隐藏 hint 后，left/right 控件仍可能在小宽度下贴边。

---

## 四、可执行的修复建议（含具体行号）

### 建议 1（P0）：WebGL 启动前移，去掉危险探测

- index.html:288-290 增加 link rel=modulepreload 指向 ./terrain3d.js?v=57 或 vendor/three.module.js，让 app.js:1341-1348 的动态 import 尽早开始。更直接的做法：在 app.js:1413-1423 的 JSON fetch 之前并行调用 initProvinceTerrain()，只依赖 host DOM，数据回调后再填色。
- app.js:1334-1339 改为只创建 1 个 canvas，成功后不 loseContext，把这个 context 交给 createTerrain（需要 terrain3d.js:10 支持传入 context），或直接用 try/catch createTerrain 取代独立 webglOK。
- 目的：减少一次 WebGL context 创建/丢失，缩短首屏串行链。

### 建议 2（P0）：静态底图作为首屏主视觉，WebGL 失败也保留图像

- index.html:54-57 在 stage 内加 img class=stage-fallback src=data/surround.png?v=3，初始显示；WebGL 首帧后透明化或移除。
- app.js:1363-1387 的 glFail 不移除底图，只在底图上叠提示条和重试按钮。
- styles.css:85-91 给 stage-fallback 加 object-fit:contain;width:100%;height:100%，与 stage.glflat 共存。这样 WebGL 失败时用户仍看到地图。

### 建议 3（P0）：按当前视口/LOD 请求，取消首屏 9 年 L0 全量预载

- app.js:1308-1318 改为只预载当前年 lo，或推迟到播放按钮点击后再 preloadNdviLo(ys)。app.js:246-250 的 setLayer 同理，只预载当前年。app.js:1004-1014 的播放前预载保留但改为流式：播放到哪年才请求哪年，不阻塞 timer。
- app.js:1321-1324 的 finish 计数不再把 10 张图片算进首屏进度，只统计首屏必需资源。

### 建议 4（P0/P1）：NDVI L2 瓦片避免 6144² RGBA 常驻

- terrain3d.js:341-345 的 L2 若必须保留，改成瓦片稀疏纹理：用 bboxOf(soloAd)（terrain3d.js:1178-1191）得到范围，只把相交瓦片上传为小纹理，shader 用 uv 映射，替代 terrain3d.js:372-389 的整幅 tileCv。
- 短期方案：terrain3d.js:372-389 把 getImageData 区域限制到 bboxOf(soloAd)，返回小尺寸 RGBA 加 bbox 元数据，ndviAt 按 bbox 映射采样。峰值可从 151MB 降到几 MB。
- terrain3d.js:386 的 Promise.all(tiles.map(...)) 限制并发 2–4。
- terrain3d.js:368-370 的 L1 上限 2 保留；把 L2 也纳入有界 LRU（例如 1 个县），避免跨县重复分配。

### 建议 5（P1）：县级 detail 分级与释放

- terrain3d.js:607-663 的 buildDetail 根据设备能力分级：DT=1536 或 2048 起步，高 DPR/大内存再升 3072。保持大致画质时，1536 在手机屏幕上肉眼差异很小，内存从约 180MB 降到约 45MB。
- terrain3d.js:1192-1231 的 soloCounty 切换县时先 dispose 旧 detail 的 E0/SH22/SH11/GRAD/BORDER/CI/data/DataTexture，避免两个县的 180MB 缓冲共存。terrain3d.js:1356-1365 的 resetSolo 同理。
- app.js:637-660 在 showCountyView 里先展示低清地形或 2D 县着色，再异步构建 detail，不用 await buildDetail 阻塞视图切换。

### 建议 6（P1）：修复交互与事件 bug

- app.js:267-295：给每个 new Image 加 onerror = reject，并给 composeShot 包 8s 超时，失败时 toast 提示。
- app.js:1004-1033：startPlay 开头先 clearInterval(st.timer)；所有 await 后检查 st.playing 仍为 true 再设置 interval。
- app.js:1142-1174：合并三个 document click 到一个 handler，按 closest 分发，减少重复扫描。
- app.js:1190-1214：给 tip 建 byAd Map（app.js:1429-1447 已有索引机会），hover 时 O(1) 取记录；缓存 tip HTML，只在 ad 变化时重建。
- app.js:772-783：唯一命中直接 showCountyView(ad)，跳过中间 showView('map') 和 repaint。
- clock.js:3-13：缓存 DOM 节点，document.visibilityState 为 hidden 时暂停 tick。
- charts.js:22-27,394：把 paper: '#f7f5f0' 加进 C，消除 fallback 与 CSS 变量的分裂。

### 建议 7（P2）：渲染循环与上下文管理

- terrain3d.js:1305-1310：加 visible/idle 判定，document.hidden、host.offsetParent 为 null、抽屉打开时暂停 renderer.render，只保留必要时重绘。可用 IntersectionObserver 观察 canvas。
- terrain3d.js:187-194：webglcontextlost 时 cancelAnimationFrame，restored 时重建关键资源或至少重新 paintOne()，避免只显示恢复中文字。
- terrain3d.js:1312-1321：ResizeObserver 回调对尺寸做阈值判断（宽或高变化超过 2px 才 setSize），避免布局抖动触发重复重建 framebuffer。

### 建议 8（P2）：保持画质前提下的素材体积优化

- terrain3d.js:372-389 的瓦片 WebP 解码后放大成 6144² RGBA。真正影响画质的是瓦片原始 WebP 尺寸，不是 RGBA 缓冲。建议把瓦片输出尺寸压到 NC=3072（terrain3d.js:21）或 bbox 局部 2048²，配合 terrain3d.js:391-429 已有的双线性 ndviAt 采样维持视觉平滑，减少 4× 内存。
- terrain3d.js:431-454 土地利用 class 同样从 6144² 降到 3072² 或按 bbox 局部缓存。
- index.html:9-10 对 archive.html、sources.html 做 prefetch；若目标是首屏减负，这两项会抢占带宽，建议移除，或改为 idle 时再注入。

---

## 修复优先级 P0/P1/P2

P0（立即做，直接决定首屏可打开与体积峰值）
1. 去掉 app.js:1334-1339 的临时 WebGL context 丢失探测，前移 terrain3d.js 模块加载（index.html:288-290、app.js:1341-1348）。
2. index.html:54-57、styles.css:85-91、app.js:1363-1387：静态底图作为首屏与 WebGL 失败时的主视觉。
3. app.js:1308-1318 取消首屏 9 年 L0 全量预载，只加载当前年或播放时流式加载。
4. terrain3d.js:372-389：NDVI L2 不再分配 6144² RGBA，改为 bbox 局部纹理并限制瓦片并发。

P1（一轮迭代内完成，解决卡顿与交互 bug）
1. terrain3d.js:607-663 县级 detail 分级与旧资源释放。
2. app.js:267-295 图片 onerror/超时；app.js:1004-1033 播放 timer 竞态。
3. app.js:772-783 唯一命中搜索跳过中间重绘；app.js:1142-1214 合并 document click 与 tip 索引缓存。
4. styles.css:441-445 加载进度更明确，当前 11px 小字不足以表达 6 JSON、10 图片、shader 编译的进度。

P2（打磨与防回归）
1. terrain3d.js:1305-1310 渲染循环 idle/hidden 暂停，contextlost/restored 资源重建。
2. charts.js:22-27,394 补齐 C.paper；clock.js:1-14 DOM 缓存与 visibility 暂停。
3. index.html:9-10 移除或延迟非首屏页面 prefetch；terrain3d.js:431-454 土地利用分类图降分辨率或局部缓存。

---

## 可复现步骤/验证命令

所有路径相对 /Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026，命令均只读或在本地静态服务器执行，不改源码。

1. 基线体积与请求清单

    cd /Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026/web
    du -sh . data vendor
    find data -maxdepth 2 -type f -print0 | xargs -0 stat -f '%z %N' | sort -nr | head -40

   检查 data/layer-ndvi-*.webp、data/tiles/**、data/heights-384.bin、data/county-index.png 的实际大小，与报告的 TypedArray 峰值对照。

2. 首屏请求瀑布验证（NDVI 过早预载）

   Chrome DevTools → Network → Disable cache → 打开本地静态服务器上的 index.html。预期看到 app.js:1308-1318 立即请求 layer-ndvi-2018..2026-lo.webp 与当前年 mid；app.js:1416-1423 同时请求 6 个 JSON；app.js:1341-1348 的 terrain3d.js?v=57 在 JSON 完成后才出现。修复后预期：首屏只请求当前年 NDVI 与必要 JSON，terrain3d.js 与 JSON 并行。

3. WebGL context 探测问题

   DevTools Console 执行：

    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(t,...a){ if(String(t).includes('webgl')) console.log('getContext',t,new Error().stack); return orig.call(this,t,...a); };

   刷新页面：app.js:1334-1339 会记录一次临时 canvas 调用，紧接着 loseContext，随后 app.js:1388-1410 才真实初始化。修复后应只有真实 renderer 的一次 getContext。

4. 县级 buildDetail 内存峰值

   Chrome DevTools → Performance monitor 或 Memory heap snapshot → 搜索一个县或点地图标记进入县页。预期在 terrain3d.js:607-663 分配后出现多个 3072² Float32Array，JS heap 瞬间上升 100MB+。修复分级后应明显降低。

5. 截图 onerror bug

   DevTools Network → Request blocking → 添加 *surround.png* 或任一 layer-ndvi-*。点击页面的下载长图/截图按钮（app.js:297-306），预期按钮无响应；修复后应弹出失败提示或超时。

6. 播放 timer 竞态

   打开首页 → 切到 NDVI 图层 → 连续点击播放/暂停 5 次（app.js:1096-1098、app.js:1004-1033）。观察年份滚动速度是否翻倍；Performance 录制看 applyYear 调用频率是否大于 retimePlay() 设定。修复后应始终只有一个 interval。

7. 唯一命中搜索重绘

   Performance 录制 → 搜索唯一县名（如淳安县）→ 查看 app.js:772-783 是否先调用 showView('map') 触发 repaint，再进入 showCountyView。修复后应直接进入县页。

8. 静态检查命令

    cd /Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026
    grep -n "C.paper" web/charts.js
    nl -ba web/app.js | sed -n '267,306p;772,783p;1004,1033p;1308,1332p;1341,1348p;1363,1410p;1416,1456p'
    nl -ba web/terrain3d.js | sed -n '18,21p;59,72p;92,131p;238,247p;341,390p;391,429p;607,663p;1192,1231p;1305,1321p'
    nl -ba web/index.html | sed -n '8,10p;54,57p;288,290p'
    nl -ba web/styles.css | sed -n '85,105p;441,445p'

---

## Test Updates（本次只读审查未改测试）

本次未发现被审查范围内现成测试文件。建议新增的最小回归测试：

- 对 composeShot()：在 jsdom 中 mock Image 触发 onerror，断言 Promise reject。
- 对 startPlay()/retimePlay()：用 fake timers 断言多次调用后仅存在一个活跃 interval。
- 对 setLayer() / startBackground()：用 playwright network 断言首屏只请求当前年 NDVI。
- 对 terrain3d L2：断言瓦片并发小于等于 4，且不会分配 6144² RGBA。

## Evidence（关键证据索引）

- 首屏加载链：app.js:1416-1423 → app.js:1449-1456 → app.js:1388-1410 → app.js:1341-1348。
- NDVI 预载：app.js:1308-1318、app.js:1328-1331、app.js:246-250、app.js:1004-1014。
- 纹理内存：terrain3d.js:238-247、terrain3d.js:341-390、terrain3d.js:607-663、terrain3d.js:431-454。
- WebGL 检测与降级：app.js:1334-1339、app.js:1363-1387、styles.css:85-91、index.html:54-57。
- 交互 bug：app.js:267-295（无 onerror）、app.js:1004-1033（timer 竞态）、app.js:772-783（唯一命中重复重绘）、app.js:1190-1214（hover 线性扫描）、charts.js:22-27,394、clock.js:1-14、scrollnav.js:56-70。
