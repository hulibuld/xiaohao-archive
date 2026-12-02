# UX / 参赛文案审查报告（ux-copy-audit）

审查范围：`web/index.html`、`web/archive.html`、`web/sources.html`、`web/styles.css`、`web/charts.js`、`web/app.js`、`web/data/recs.json|archives.json|stats.json`、`screenshots/` 清单、`作品帖.md`、`参赛计划书.md`、`参赛规划.md`。
视角：评委 / 普通用户 / 读屏用户。
方法：静态源码逐行核对 + 数据字段交叉验证 + 截图文件时间戳比对。本报告只读，未修改任何站点代码。

---

## 总体结论

站点本身的可访问性基础好于预期：有语义化 `sr-only`、`aria-pressed`、`aria-autocomplete`、`aria-activedescendant`、抽屉焦点陷阱、`prefers-reduced-motion`、触控 44px 命中区（`styles.css:543-582`、`app.js:719-740,914-939`）。但**参赛文案和站点之间存在一批硬性不一致**，其中「发布前删掉这一段」和「截图为旧版」属于投稿前必须清除的直接事故；另有若干信息架构与读屏缺陷会实质影响评委体验。

---

## 一、P0 级：投稿前必须修复

### D1. 作品帖未删「发布前删掉」段落，且自曝截图是旧版
- 位置：`作品帖.md:153-158`
- 原文证据：
  - 第 153 行：`## （发布前删掉这一段）还差的四样东西`
  - 第 157 行：`文中站点截图摄于口径修订前，数字与图例为旧版；终验通过后由蓝队按修订后站点……重新截图替换，避免图文不符。`
  - 第 158 行：`删掉本段（用户执行）`
- 影响：这 6 行直接告诉评委「这份作品帖是未完成稿、配图与站点不符」。即使内容本身优秀，也会在第一时间被判定为准备不足。
- 证据链：截图全部生成于 2026-11-17 23:57 – 11-18 00:05；`web/data/recs.json` 的 `built: "2026-11-16"` 但 `reclassified: "2026-11-20"`；`web/data/archives.json` 的 `built: "2026-11-20"`。截图早于最终重分类口径至少 2 天。
- 复现：打开 `作品帖.md` 滚动到末尾；对比 `screenshots/05-统计页.png`（11/18 00:05）与当前 `web/data/stats.json` 的双口径图。

### D2. 参赛规划仍停留在旧口径 181 条 / 30 县 / 51 公告页 / 深档案 6 条
- 位置：`参赛规划.md:4,95,102,119-123,140,142,161`
- 证据：
  - 第 95 行：`181 条记录，每条底下都挂着原公告链接；30 个县级区划、51 个公告页`
  - 第 4 / 123 / 161 行：`深档案 6 条` / `现在是 6 条` / `深档案 6 条 → 3 条`
  - 第 102 行：`全站统一口径「181 条实名记录 + N 个深档案」`
- 反证：`web/data/recs.json` 的 `meta.records=200, meta.counties=39, meta.srcDone=64`，`web/data/archives.json.items` 实测长度 12；`index.html:7,15` 与 `作品帖.md:11,140` 均已改为 200/39/64/12。
- 影响：这是项目内部文档，但若评委要求查看规划材料或作者按规划文案发帖，会把错误数字带进正式提交。第 95 行还是「三个优势」里论证数据可溯源的核心段落，错得最刺眼。
- 验证：`python3 -c "import json; d=json.load(open('web/data/recs.json'))['meta']; print(d['records'], d['counties'], d['srcDone'])"` → `200 39 64`。

### D3. 作品帖引用「植被覆盖图层」文案与站点实际按钮不符
- 位置：`作品帖.md:100,104,108` 描述「四个图层」「植被覆盖 / 海拔分层 / 等高线」「截图 8 植被覆盖图层」，并长段论证 NDVI 数据来源。
- 反证：`web/index.html:61-65` 和 `:207-211` 实际有 5 个图层按钮：核销记录 / 植被覆盖 / **土地利用** / 海拔分层 / 等高线；`参赛规划.md:119` 明确写「4 个图层：核销记录 / 植被覆盖 / 海拔分层 / 等高线」。
- 影响：作品帖没有为第 5 个图层「土地利用」提供任何说明，但站点显著展示且可点击。评委点开后会产生「帖子里没写的隐藏功能」的困惑；同时作品帖声称「四个图层」与现场数量不符，属于可当场验证的图文不一致。
- 验证：打开 `web/index.html`，数 `#layersP` 下 `.lay` 按钮数量 = 5。

---

## 二、P1 级：影响评委理解与可访问性

### D4. 统计图表 SVG 对读屏完全隐藏，且无等价文本
- 位置：`web/charts.js:47-48`
- 证据：`'<svg class="ch' + ... + '" ... role="img" aria-hidden="true">'`：所有 10 张统计图 + 3 张县页图均被 `aria-hidden="true"` 隐藏；`figcaption` 和 `fignote` 只描述口径，不含图中具体数值（柱高、占比、县名排序）。
- 影响：读屏用户只能听到「一年销掉多少 / 按公告写明的核销年份堆叠」这样的标题，拿不到「2025 年 46 行、18 份公告」等核心数据。这与站点「可复核档案」定位冲突。
- 验证：用 VoiceOver 打开 `index.html#stats`，Tab 到任一 `#chYear` 容器，读屏不会播报图表内容；DOM 检查 `document.querySelector('#chYear svg').getAttribute('aria-hidden')` 返回 `"true"`。

### D5. 抽屉对话框缺少可访问名称
- 位置：`web/index.html:277`：`<article class="drawer-body" id="drawerBody" role="dialog" aria-modal="true"></article>`
- 证据：动态注入内容见 `app.js:860`（有 `<h2>` 标题与 `#dclose` 按钮），但 `#drawerBody` 从未设置 `aria-labelledby` 或 `aria-label`。
- 影响：读屏打开抽屉时只报「对话框」，不报是哪条记录；焦点陷阱虽正确（`app.js:914-939`），用户仍需自己摸索上下文。
- 验证：打开任一记录，检查 `document.getElementById('drawerBody').getAttribute('aria-labelledby')` → `null`。

### D6. 42 与 54 的来源/记录口径在同一页面并列，没有解释
- 位置：`web/sources.html:50` vs `:74-77`
- 证据：第 50 行写「`42` 个未见核销的公开来源」，第 74 行写「未见核销公告的 `54` 条公开记录分两类」。数据字段 `recs.json.meta.srcPending=42, pending=54`，两者在数值上都能对上，但页面没有一句话说明「42 是来源文件数，54 是记录行数」。
- 影响：普通用户会把这当成自相矛盾——同一件事一会儿 42 一会儿 54。而作品帖通篇用 54，评委点进来源页看到 42 会产生质疑。
- 验证：`python3 -c "import json; m=json.load(open('web/data/recs.json'))['meta']; print(m['srcPending'], m['pending'], m['pendingHazard'], m['pendingEvent'])"` → `42 54 10 44`。

### D7. 移动端触摸手势提示被完全隐藏
- 位置：`styles.css:105`：`@media (max-width:760px){.stagehint{display:none}}`
- 反证：`index.html:81,232` 已准备好 `.ht`（「单指平移 · 双指旋转与缩放」）并通过 `@media (pointer:coarse)` 切换显示（`styles.css:104`），但 760px 以下整个提示层被 `display:none`。
- 影响：手机上三维地图告一段落时，用户不知道可以双指旋转缩放。这不是「可访问性缺失」，而是**已有实现被 CSS 覆盖掉**，属于真 bug。
- 验证：Chrome 设备工具切到 390px 宽，加载首页，`stagehint` 的计算样式 `display:none`。

---

## 三、P2 级：信息架构与精细度

### D8. 作品帖「五个章节」的图像清单与实际截图数量不符
- 位置：`作品帖.md:126` 称「来源与判断页五个章节……全站最该被截图的一页」，配 `screenshots/10-来源与判断.png`（1440×2600）。
- 反证：`sources.html:47-118` 确有 5 个 `section.srcsec`，内容一致；但截图长宽比 2600/1440≈1.8，作品中内嵌展示时五个章节文字势必缩小到不可读。评委若点开大图尚可，若只看帖子内联预览则等于没放。
- 建议性质：非 bug，属呈现手段问题。可改为 5 段分屏截图或给长图加锚点说明。

### D9. 「土地利用」图层在作品帖与参赛计划书中完全缺席
- 位置：`参赛计划书.md:25` 提到「土地利用：ESA WorldCover 2021」，但 `作品帖.md` 全文未出现「土地利用」；`sources.html:58` 详述植被覆盖的 NDVI 合成口径，却没有同等级别的「土地利用」数据来源条目。
- 影响：站点展示 5 个图层但只有 4 个有充分文档支撑。评委追问第 5 个图层的数据来源时，来源页_answer_是空白的。`index.html:7` 的 description 也写「四层专题图」，与 5 个按钮冲突。
- 验证：在 `web/` 目录 grep "WorldCover"，只在 `参赛计划书.md` 与可能的 JS 中出现，`sources.html` 无对应说明。

### D10. 时间轴图例说明「无落款年份者按公告 URL 年份补入着色」但也计入年份图
- 位置：`index.html:95` 与 `:125`
- 证据：第 95 行说「无落款年份者按公告 URL 年份补入着色」，第 125 行说「另 3 行落款缺失（磐安 2025 年公告，年份据公告 URL 补得）不计入本图」。
- 影响：这不是错误，而是两套口径并存但未统一措辞。用户在地图上看到 3 条被补年的记录，在年份图上找不到，需要读两段脚注才能理解。属于可解释性摩擦，不是数据 bug。

### D11. 站点体积与参赛计划书的承诺冲突（跨专项提示）
- 位置：`参赛计划书.md:67`：`包体 <50 MB、单文件 <10 MB`
- 实测：`du -sh web` = **172M**；单文件 `data/layer-ndvi-2023.png` ≈ 9.9 MB、`layer-ndvi-2025.png` ≈ 8.7 MB，均接近或超过 10 MB 上限（KB 单位分别为 10136 / 8856）。
- 影响：这是项目最高目标（降体积）的直接证据。UX 视角只指出「计划书承诺与现状不符」这一文案事实，具体优化由体积专项处理。

---

## 修复优先级 P0 / P1 / P2

| 优先级 | 编号 | 问题 | 最小修复 |
|---|---|---|---|
| **P0** | D1 | 作品帖残留「发布前删掉」段 + 自认截图旧版 | 删除 `作品帖.md:153-158` 整段；按最终站点重截 12 张图并替换 |
| **P0** | D2 | 参赛规划 181/30/51/6 条旧口径 | 全文替换 181→200、30→39、51→64、6→12；核对 `recs.json.meta` |
| **P0** | D3 | 作品帖「四个图层」与站点 5 个按钮不符 | 作品帖补「土地利用」图层说明，或站点隐藏该按钮二选一 |
| **P1** | D4 | 图表 SVG `aria-hidden=true` 无文本替代 | 去掉 `aria-hidden`，为每个 SVG 加 `aria-label` 含关键数值；或在 `figure` 内加 `.sr-only` 数据摘要 |
| **P1** | D5 | 抽屉对话框无 `aria-labelledby` | 打开抽屉时把 `#drawerBody` 的 `aria-labelledby` 设为内部 `<h2>` 的 id |
| **P1** | D6 | 来源页 42/54 并列无解释 | 在第 50 行补一句「42 为来源文件数，54 为记录行数，一份来源可含多条记录」 |
| **P1** | D7 | 移动端手势提示被 CSS 隐藏 | 删除 `styles.css:105` 的 `.stagehint{display:none}`，或改为缩小字号而非隐藏 |
| **P2** | D8 | 来源页长图 2600px 内联不可读 | 拆成 5 张分屏图或在帖子中给长图加目录锚点 |
| **P2** | D9 | 土地利用图层缺文档 | `sources.html` 补 WorldCover 2021 来源条目；`index.html:7` description 改「五层专题图」 |
| **P2** | D10 | 补年口径两处措辞不一 | 统一为「地图着色含 3 条 URL 补年记录，年份统计图仅计 197 条有明确落款者」 |
| **P2** | D11 | 计划书 50MB 承诺与 172M 实测冲突 | 更新计划书数字，或完成体积优化后同步文案 |

---

## 可复现步骤 / 验证命令

```bash
ROOT=/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026
cd "$ROOT"

# D1：看到未删的发布前说明
grep -n '发布前删掉\|截图摄于口径修订前' 作品帖.md

# D2：对比规划旧口径与实际数据
grep -n '181 条\|30 个县级\|51 个公告\|深档案 6 条' 参赛规划.md
python3 -c "import json;m=json.load(open('web/data/recs.json'))['meta'];print('实际',m['records'],m['counties'],m['srcDone'],len(json.load(open('web/data/archives.json'))['items']))"

# D3 / D9：数图层按钮、确认土地利用缺文档
grep -c 'class="lay' web/index.html
grep -n '土地利用' 作品帖.md sources.html web/sources.html 2>/dev/null || echo '作品帖/来源页无土地利用'

# D4：图表 aria-hidden
grep -n 'role="img" aria-hidden="true"' web/charts.js

# D5：抽屉无名称
grep -n 'drawerBody' web/index.html web/app.js | head -5

# D6：来源页 42/54
grep -n '42 个未见核销\|54 条公开记录' web/sources.html

# D7：移动端隐藏手势提示
grep -n 'stagehint' web/styles.css

# D1 证据：截图时间 vs 数据修订时间
ls -l --time-style=long-iso screenshots/ | head -5
python3 -c "import json;print(json.load(open('web/data/recs.json'))['meta']['reclassified'],json.load(open('web/data/archives.json'))['built'])"

# D11：体积
 du -sh web
find web -type f -exec du -k {} + | sort -rn | head -10
```

浏览器手工验证（D4/D5/D7）：
1. `cd web && python3 -m http.server 8080`，访问 `http://localhost:8080/index.html`。
2. Chrome DevTools → Accessibility 面板 → 勾选「Show accessibility tree」，查看任一统计图 SVG 节点：不存在可访问名称（D4）。
3. 点开任一记录 → 检查 `#drawerBody` 的 accessibility node name 为空（D5）。
4. DevTools 设备工具切到 390×844 → 检查 `.stagehint` computed style `display: none`（D7）。
