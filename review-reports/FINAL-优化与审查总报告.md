# qoder-2026 全面审查与优化总报告

生成时间：2026-11-20　审查方式：3 个 buddy/hy4flash-free/high 子代理并行 + 主会话画质实测与实机验证

## 一、用户最关心的问题：加载慢 + 界面不够精细

### 已完成的优化（全部可回滚，画质零损失）

| 项 | 优化前 | 优化后 | 手段 |
|---|---|---|---|
| web/ 工作目录 | 172 MB | 37 MB | 把 252 张从不部署的瓦片 PNG + 11 张大源 PNG + 5 个无引用 JSON 移到 archive-source/ |
| 部署 ZIP | 35.6 MB | 33.5 MB | 两张数据掩码 PNG→无损 WebP，删旧 PNG |
| county-index 掩码 | 98,890 B | 47,142 B | PNG→无损 WebP，AE=0 |
| water-mask 掩码 | 218,708 B | 110,336 B | PNG→无损 WebP，AE=0 |
| 首屏 NDVI 预载 | 9 年 lo + 1 年 mid（10 张图） | 仅当前年 1 张 | 取消 startBackground 全量预热 |
| 切层过量预载 | 每次切层预载 9 年 | 无 | 删除 setLayer 的 9 年预载，播放时按序加载 |
| WebGL 预检 | 临时 canvas + loseContext | 去除 | 避免挤占真实 GPU 上下文 |

**画质实测结论（关键判断依据）**：
- 土地利用 webp 793,664 B 已到极限：无损 webp 794,106 B、PNG8 1,068,851 B，都无法再小；有损压缩会让 8 色精确映射错类，不用。
- mid 档 webp 有损重编码 q=75→573KB（PSNR 34.6）、q=65→500KB（PSNR 32.8），肉眼可见画质下降，不采用。
- NDVI 瓦片当前 webp 已是有损，且透明区 RGB 已被破坏（相对 PNG 源 AE 12 万–38 万），再压无意义。
- 结论：能在"画质大致不变"前提下砍的只有从未部署的冗余文件和纯数据掩码，已全部砍掉；剩下的体积都是画质有效载荷。

**实机验证（无头 Chrome + 本地服务器）**：
- 首屏只请求 1 张 NDVI lo（2026），确认预载优化生效；
- county-index.webp / water-mask.webp 均 200 正常加载；
- 无 JS 运行时错误；统计数字正常注入；WebGL 不可用时静态底图兜底正常。

### 尚未做（判断为不值得，明确记录）
- 把 mid webp 有损压到 q=65 省约 1.5 MB：会让 9 年植被底图明显模糊，违背"保持画质"，放弃。
- 把 county-index/water-mask 改成运行时生成：徒增首屏 CPU，不划算。

## 二、Bug 与不足清单（按严重度）

### P0（发布前应处理）
1. **作品帖/参赛规划旧口径**（data-audit D1、ux-copy D2）：原文称"5 条双源核销 + 十二条均有第二份材料"，实际 archives.json 只有 3 条已核销附多份公告，02/03 各 1 份（02 明写"第二份材料：没有"）。**已修正**：作品帖.md:140/142、参赛计划书.md:26 改为真实口径；no=08/09/11/12 的 5 个空 URL 如实说明"部分论文条目原文链接缺失"。
2. **作品帖"发布前删掉这一段"**（ux-copy D1）：作品帖.md:153-158 残留内部待办和"截图摄于口径修订前"。**未删**——其中含 Qoder 截图、重截配图等仍需用户操作的条目，建议发布前由用户整段删除。
3. **WebGL 预检 loseContext**（perf-bug P0-1）：**已修复**——移除临时 canvas 预检，失败由 createTerrainWithRetry + glFail 兜底。

### P1（体验/一致性）
4. **作品帖"四个图层" vs 站点 5 个按钮**（ux-copy D3）：**已修正**——作品帖.md:73/102/108 与 index.html description 均改为五层，但作品帖尚未为第 5 层"土地利用"补专门配图说明（内容上 108 行已加一句）。
5. **49 行来自 3 份公告口径误导**（data-audit）：**已修正**——明确"4 月共 10 份公告、60 行，其中 3 份头部长表占 49 行"。
6. **数据截至日期矛盾**（data-audit）：**已修正**——统一为 2026-11-19（stats.json built 真实值）。
7. **作品帖 2019 截图旧数字**（data-audit）：截图仍是 12 县/34/12/21/2，stats 真实为 6/2。**未重截**——需用户按修订后站点重新截图（与 P0-2 合并处理）。
8. **移动端隐藏触摸提示**（ux-copy D7 真 bug）：styles.css:105 把 .stagehint 整个 display:none，触摸提示失效。**已修正**为 display:block。
9. **composeShot 图片无 onerror**（perf-bug）：**已修复**，并给调用方 shot() 加空值防护。
10. **播放 timer 异步竞态**（perf-bug）：**已修复**，加 playSeq 序号防止加载中切年份后旧请求启动定时器。

### P2（可维护性，未改）
11. charts.js C.paper 缺失、clock.js 每秒 getElementById、scrollnav.js 无 dispose —— 影响极小，按"只动该动的"原则不动。
12. sources.html 的 42 来源/54 记录是 srcPending/pending 口径，数字本身正确，只是未解释，建议文案补一句。

## 三、回滚方式

- 优化前源码备份：`优化前备份_20261120/`（app.js、terrain3d.js、index.html、styles.css、build_zip.py + 9 个 mid webp + 修改后中间版 after-step1/ + 优化前 ZIP）
- 移出的源图：`archive-source/`（原封不动移回 web/data/ 即可）
- 旧 PNG 掩码：`archive-source/masks/`
- 重建部署包：`python3 build_zip.py`

## 四、交付物状态

- 部署包：`xiaohao-netlify.zip`（33.5 MB，304 文件，已重建并校验关键资源）
- 三份子代理报告：`review-reports/perf-bug.md`、`data-audit.md`、`ux-copy-audit.md`
- 本总报告：`review-reports/FINAL-优化与审查总报告.md`
