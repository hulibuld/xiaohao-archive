# 数据口径审查报告（data-audit）

## 审查范围与结论

审查对象：bake_stats.mjs、web/data/recs.json、web/data/stats.json、web/data/archives.json、web/data/county-index.json、web/data/layer-ndvi-years.json、web/data/ndvi-tiles-*.json，以及参赛计划书.md、作品帖.md、参赛规划.md、web/sources.html 中相关数字口径。

核心口径大部分能对上：recs.json 共 254 条，其中已核销 200 条、待核销 54 条；已核销来源 64 份、县 39 个；待核销 10 条 hazard / 44 条 event；两轨合计 56 个县；county-index.json 90 条；archives.json items 12 条；stats.json 的 107/93、108/92、4 月 60 行、12 月 50 行/18 份、省厅 459+1081+4768=6308、28+69+407=504 均能复算。

但发现 9 类问题：深档案“双源”与链接字段不符、2019 截图数字为旧口径、参赛规划保留旧口径、stats 构建日期落后、4 月“3 份公告”表述不严谨、省厅数字缺少数据层来源 URL、威胁人数 212/213 未复核、作品帖对 30°36′36″ 的当前状态表述陈旧、3 条空落款日期未明确披露。以下按严重度列出，证据均给文件路径和行号或数据字段路径。

---

## D1【P0】深档案“十二条均有第二份公开材料 / 5 条双源核销”与 archives.json 不符

文档位置：
- 参赛计划书.md:26：“十二条目均有第二份公开材料”“5 条从核销公告出发另附论文（双源核销）”。
- 作品帖.md:140：“12 条深档案；深档案＝5 条双源核销 + 1 条未核销 + 6 条无公告而由论文侧补账”。
- 作品帖.md:142：“5 条从核销公告出发另附论文（双源核销）”。
- 参赛计划书.md:80 与作品帖.md:124 还强调来源页要载明“全部原始链接”。

数据证据：
- archives.json:1，items 数组 kind 计数为：已核销 5、未核销 1、无公告 6。
- archives.json:1，items[1]（no=02，巍山镇南前村村道边坡）kind=已核销，src 长度为 1，facts 里明确写“第二份材料：没有”；它不是双源核销。
- archives.json:1，items[2]（no=03，展茅街道晓辉村黄湾弄 3~6 号屋后边坡）kind=已核销，src 长度为 1，也只有一条公告链接；它不是双源核销。
- archives.json:1，items[3]/items[4]/items[5]（no=04/05/06）src 长度分别为 4/3/3，这三才是数据上成立的多材料条目。
- archives.json:1，items[7].src[0][2] 为空字符串（no=08 山门口滑坡）；items[8].src[0][2] 为空字符串（no=09 大明山景区崩塌群）；items[10].src[0][2] 与 items[10].src[1][2] 均为空字符串（no=11 稽东镇）；items[11].src[2][2] 为空字符串（no=12 苏村第三条论文）。
- web/sources.html:86–94 的文字列出这些论文，但 :88（山门口）、:89（大明山）、:91（稽东）没有对应可点击 URL；:92 苏村第三篇也没有链接。

判断：文档把“5 条已核销”误写成“5 条双源核销”，数据只支持 3 条；同时“每条都可点开第二份材料”被空 URL 破坏。这是可复核性主链断裂，发布前应作为阻断项处理。

修复方向：要么补齐第二来源的 DOI/CNKI/永久链接并把 02/03 改为单源公告，要么把文案改为“3 条双源核销 + 2 条单公告样本 + 1 条未核销 + 6 条论文侧补账”，并把空 URL 明确标成“未取得原文/无可点击链接”。

---

## D2【P1】作品帖 2019 年截图数字与当前数据矛盾

文档位置：
- 作品帖.md:45：“同一屏把时间轴拖到 2019 年：地图上只剩 12 个县还有色，四格变成 34 / 12 / 21 / 2（公开记录 / 有公开记录的县 / 核销公告写明落款年份 / 成因线索）”。
- 作品帖.md:157 已声明“文中站点截图摄于口径修订前，数字与图例为旧版”，但正文 :45 未标注“旧口径”，仍以当前口吻陈述。

数据证据：
- stats.json:1，years[1] 为 year=2019,total=6,ann=2。
- recs.json:1，kind=已核销且 issued 中年份为 2019 的记录为 6 条，涉及县 2 个，能读出成因线索 1 条；用“任意年份数字包含 2019”“首个年份=2019”两种宽松口径复算也仍是 6/2/1。
- stats.json:1，counties.withRecords=39，不存在“2019 年 12 个县”的当前聚合字段。

判断：34/12/21/2 是旧截图口径，不是当前 stats.json/recs.json 可复算结果。要么重截 2019 图并改成 6/2/1/6 或按前端四格实际字段重新取数，要么在 :45 明写“旧版截图，数字已失效”。

---

## D3【P1】参赛规划.md 保留大量旧口径，未标历史稿

文档位置：
- 参赛规划.md:95：“181 条记录”“30 个县级区划”“51 个公告页”。
- 参赛规划.md:102：“181 条对省厅 6308 处，只有 2.9%”“181 条实名记录”。
- 参赛规划.md:120：“8 张图”。
- 参赛规划.md:123、:138、:142：“深档案……现在是 6 条”“每条的第二份材料（6 条）”“现已统一为 181 / 30 / 51 / 6”。

数据证据：
- recs.json:1，已核销 200 条、已核销来源 64、已核销县 39。
- stats.json:1，n=200、announcements=64、counties.withRecords=39、yearRange=[2018,2026]。
- archives.json:1，items.length=12。
- 作品帖.md:36 与 stats.json 的图表项一致，为十张图，不是八张。
- 参赛规划.md:4 也仍写“数据截至 2026-11-16”“尚未部署公网、尚未发帖”，与作品帖.md:132 的公网链接和 :140 的 2026-11-20 截止口径冲突。

判断：若参赛规划.md 是对外交付文档，这些旧数字会造成评审混淆；若只是过程稿，应在文件头明确“历史规划，数字已作废，以作品帖.md/参赛计划书.md 为准”。

---

## D4【P1】stats.json 构建日期与“数据截至 2026-11-20”不一致

文档位置：
- 作品帖.md:140：“数据截至 2026-11-20”。
- 参赛计划书.md:67 要求持续更新留痕。

数据证据：
- stats.json:1，built=2026-11-19。
- archives.json:1，built=2026-11-20。
- bake_stats.mjs:205 写明 built 取运行当天 new Date().toISOString().slice(0,10)。

判断：不是聚合值错误，但构建元数据落后于文档声明日期，会让“截至 11-20 全站口径已统一”的说法缺少 stats 侧证据。重新运行 bake_stats.mjs 或修正文案日期即可。

---

## D5【P1】“4 月 49 行来自 3 份公告”表述不严谨，实际是来自 3 份头部公告

文档位置：
- 参赛计划书.md:41：“4 月 60 行里 49 行（82%）来自 3 份公告，是表格长度造成的假峰”。
- 作品帖.md:118：“4 月 60 行里 49 行（82%）来自 3 份公告，是表格长度造成的假峰”。

数据证据：
- stats.json:1，monthPeak.aprilRows=60、aprilTop3Rows=49、aprilTop3Share=82，但 monthPeak.aprilAnn=10，months[3]（4 月）ann=10。
- bake_stats.mjs:185–190 明确 aprSc 是所有 4 月公告的 Map，aprTop3 只是排序后 slice(0,3)，即“前 3 份公告”。
- recs.json:1 复算 4 月 top3 src：余杭 21 行（http://www.yuhang.gov.cn/art/2023/4/27/art_1229178774_4160772.html）、瓯海 18 行（http://www.ouhai.gov.cn/col/col1229564332/art/2026/art_349d2c4ea7a14c99b01be95d2a8da6da.html）、武义 10 行（https://www.wl.gov.cn/col/col1229296604/art/2026/art_88d76f7e91fb46b8867a14409acdaacc.html），合计 49；但 4 月共有 10 份独立公告。

判断：把“前 3 份公告贡献 49 行”写成“来自 3 份公告”，会低估 4 月实际公告覆盖。应改为“49 行来自 3 份头部长表（4 月共 10 份公告）”。12 月 50 行/18 份与 stats.json monthPeak.decRows/decAnn 一致，无需改。

---

## D6【P1】省厅 6308/504/795/459/1081/4768 等数字在数据层没有来源 URL

文档位置：
- 作品帖.md:37：“看能查到第二份公开材料的记录，以及每个数字的出处”。
- 作品帖.md:141–142 使用 6308、504、795；参赛计划书.md:23 同样引用 795 与 6308；参赛计划书.md:65 称“统计页每个聚合数字可点回原始记录行，再点回公告原文”。
- web/sources.html:51 有 795 的链接 https://fzggw.zj.gov.cn/art/2021/6/9/art_1229123366_2302153.html；:52 有 6308/504 的链接 https://zrzyt.zj.gov.cn/art/2022/8/3/art_1229101716_2413831.html。

数据证据：
- stats.json:1，province 对象只有 delistedTotal=6308、bands、stock=504、stockBands，没有 url/source/sourceTitle 字段。
- recs.json:1，meta 字段 keys 为 built, records, counties, tagged, dated, disposal, pp, source, inferred, pending, pendingCounties, pendingHazard, pendingEvent, srcDone, srcPending, srcHazard, srcEvent, reclassified；没有 urls 字段。
- bake_stats.mjs:148–149、:231 直接硬编码省厅数字，未写入来源链接。

判断：数字求和正确，但可复核链路只存在于 HTML 文案，不存在于数据文件；与“每个数字出处可点回原文”的宣称不完全一致。建议给 stats.json.province 增加 sourceUrl/sourceTitle，或把链接写入 bake_stats.mjs 常量并烘进 stats.json。

---

## D7【P1】威胁人数 212/213 两条高值与脚本注释提到的“212 残留”同名，缺原文复核

文档位置：
- 作品帖.md:27、:53 用“威胁多少人”作为记录核心字段；参赛计划书.md:46 也说按公告威胁人数/财产做回溯参考。
- bake_stats.mjs:34–35 注释列举过“8 / 9 / 38 / 212 / 0 / 30°36′36″”这类抓取残留，要求“不硬猜”。

数据证据：
- recs.json:1，尚湖镇山宅村滑坡 pp=212（adcode=330727，src=https://www.panan.gov.cn/art/2024/10/21/art_1229432735_4191039.html）。
- recs.json:1，东渡镇凤山下村崩塌 pp=213（adcode=331122，src=http://www.jinyun.gov.cn/art/2024/12/18/art_1229378571_5425731.html）。
- stats.json:1，pp.bands.ge100.value=2，pp.sum=1007；这两条贡献 425（约 42.2%）的纯数字人数总和。
- bake_stats.mjs:52–56 的 ppOf 只判断 /^\d+$/，没有上限检查、字段来源校验或原文复核标记。

判断：212/213 可能真实，也可能是脚本注释所说的残留值。当前逻辑会无条件把它们当作 100 人以上并计入总和，属于高风险未核字段。应回原文核对并给异常值加 verified 标记或在 UI 注明“公告原文数字照录，未做合理性判断”。

---

## D8【P2】作品帖关于 30°36′36″ 脏值的现状表述陈旧

文档位置：
- 作品帖.md:98：“有一批记录的‘核销条件’里躺着 30°36′36″（抓取时错列到坐标），我让它把这类残片一律判为‘公告未写明’”。

数据证据：
- stats.json:1，disposalUnparsed=0。
- recs.json:1 当前 disposal 原始值集合未出现度/分/秒字符；disposal 值为“工程治理、避让搬迁、完成工程治理、完成避让搬迁、应急治理、应急排险、空字符串、应急工程治理……”等。
- bake_stats.mjs:46 的 /[°′″]/ 规则仍在，但当前数据没有命中项。

判断：作为历史修 bug 故事成立，但读者会误以为当前站点仍有此类脏值。建议改成“旧数据曾有，当前 stats.disposalUnparsed=0”。

---

## D9【P2】3 条已核销记录缺 issued，57 个空 pp、3 个非数字“行人车辆”未显式披露

文档位置：
- 参赛计划书.md:35、:42 强调缺载要如实标注；作品帖.md:61 用 54% 说明核销条件缺载比例。
- stats.json completeness 把“能定位到年份”列为 197/200。

数据证据：
- recs.json:1，3 条 issued 为空：330727010043 大盘镇小盘村北东侧山体滑坡、330727010048 新渥街道道士岙村空壳山滑坡、330727030029 双峰乡东坑村高里自然村泥石流；src 均为 https://www.panan.gov.cn/col/col1229432735/art/2025/art_165663b6355040699f58e9592277a067.html。
- stats.json:1，completeness 中“能定位到年份”197/98.5%，pp.withNumber=33，pp.bands.none=167。
- recs.json:1，pp 为“行人车辆”的 3 条、pp 为空字符串的 57 条，ppOf 统一归 none；bake_stats.mjs:52–56 只认纯数字。
- bake_stats.mjs:72–75 的 yearRange 用 min/max，:82–87 的 yearMatrix 跳过无年份记录，所以这 3 条不进入任何年份行。

判断：不是聚合公式错误，但属于字段脏值；应保留“落款未写明”的明确说明，避免读者把 197/200 与逐年 197 条之间的差额误认为漏算。

---

## 核对通过项

- 200 已核销 / 54 待核销：recs.json:1 kind 计数；stats.json:1 n=200；作品帖.md:11/:140。
- 64 份公告 / 39 县 / 56 县 / 90 县级区划：recs.json:1 与 county-index.json:1；stats.json:1 announcements=64、counties.withRecords=39、counties.total=90；作品帖.md:11/:140。
- 10 hazard / 44 event：recs.json:1 pending pclass；stats.json:1 pending.nh/ne；参赛计划书.md:36 与作品帖.md:118。
- 12 深档案及 5+1+6 分类数量：archives.json:1 items 与 kind 计数；作品帖.md:140/:142 数量对，但“5 双源”措辞错，见 D1。
- 107 成因线索 / 93 未写明：stats.json:1 completeness 最后一项 107，200-107=93；作品帖.md:27/:114。
- 108 写明核销条件 / 92 未写明：stats.json:1 disposal 与 completeness 写明核销条件 108；作品帖.md:36/:61。
- 6308 分档 459+1081+4768、504 分档 28+69+407：stats.json:1 province；参赛计划书.md:23、作品帖.md:15/:141、参赛规划.md:94。
- 4 月 60 行、49 行、82%，12 月 50 行/18 份：stats.json:1 monthPeak；参赛计划书.md:41、作品帖.md:118。
- NDVI 7 年融合口径：layer-ndvi-years.json 2018/2019/2020/2023/2024/2025/2026 tiles=24、source=Sentinel-2 L2A、gsd=10；2021/2022 为 MODIS 日期字符串；作品帖.md:108 基本一致。

---

## 修复优先级 P0/P1/P2

P0（发布前必须修）：
1. D1 深档案“5 条双源/十二条第二材料可点”与 archives.json 冲突，且 4 条来源 URL 为空。
2. D6 若坚持“每个数字可点回出处”，把省厅数字来源 URL 烘进 stats.json.province，避免只在 HTML 文案里可查。

P1（同轮修，影响评审数字可信度）：
3. D2 2019 截图数字 34/12/21/2 改为当前 6/2/1 或标明旧截图。
4. D3 参赛规划.md 旧口径 181/30/51/6/8 张图标为历史稿或统一更新。
5. D4 stats.json built=2026-11-19 与数据截至 11-20 不一致。
6. D5 4 月“来自 3 份公告”改为“来自 3 份头部长表，4 月共 10 份公告”。
7. D7 pp=212/213 回原文复核并加异常标记。

P2（文案与数据质量收尾）：
8. D8 30°36′36″ 改为历史 bug 叙述，并说明当前 disposalUnparsed=0。
9. D9 披露 3 条空 issued 与空/非数字 pp 的统计影响。

---

## 可复现步骤/验证命令

在项目根目录 /Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026 执行。以下命令只读。

     grep -nE '200 条|64 份|39 个|54 条|12 个县|34 / 12 / 21 / 2|181 条|51 个|30 个|6 条|4 月 60|49 行|3 份公告|30°36|2026-11-20|第二份公开材料|双源核销' 作品帖.md 参赛计划书.md 参赛规划.md web/sources.html

     node --input-type=module <<'JS'
     import fs from 'node:fs';
     const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
     const d = read('web/data/recs.json');
     const stats = read('web/data/stats.json');
     const archives = read('web/data/archives.json');
     const done = d.recs.filter(r => (r.kind || '已核销') === '已核销');
     const pend = d.recs.filter(r => (r.kind || '已核销') !== '已核销');
     const uniq = xs => new Set(xs).size;
     const y2019 = done.filter(r => String(r.issued || '').includes('2019'));
     console.log(JSON.stringify({
       all: d.recs.length, done: done.length, pending: pend.length,
       doneSrc: uniq(done.map(r => r.src)), doneCounties: uniq(done.map(r => r.adcode)),
       allCounties: uniq(d.recs.map(r => r.adcode)),
       pendingHazard: pend.filter(r => r.pclass === 'hazard').length,
       pendingEvent: pend.filter(r => r.pclass !== 'hazard').length,
       statsBuilt: stats.built, statsN: stats.n, statsAnn: stats.announcements,
       y2019: { rows: y2019.length, counties: uniq(y2019.map(r => r.adcode)), tagged: y2019.filter(r => Array.isArray(r.tags) && r.tags.length).length },
       april: stats.monthPeak, disposalUnparsed: stats.disposalUnparsed,
       ppGe100: stats.pp.bands.find(b => b.key === 'ge100'),
       province: stats.province,
       archivesItems: archives.items.length,
       archiveSrcLens: archives.items.map(i => ({ no: i.no, kind: i.kind, n: (i.src || []).length, emptyUrls: (i.src || []).filter(s => !s[2]).length }))
     }, null, 2));
     JS

预期：all=254、done=200、pending=54、doneSrc=64、doneCounties=39、allCounties=56、pendingHazard=10、pendingEvent=44、y2019={rows:6,counties:2,tagged:1}、statsBuilt=2026-11-19、disposalUnparsed=0；archiveSrcLens 中 no=02、03、08、09、10 显示仅 1 源或空 URL，no=11 显示 2 个空 URL。

复核 4 月 top3 与省厅来源字段：

     node --input-type=module <<'JS'
     import fs from 'node:fs';
     const d = JSON.parse(fs.readFileSync('web/data/recs.json', 'utf8'));
     const stats = JSON.parse(fs.readFileSync('web/data/stats.json', 'utf8'));
     const recs = d.recs.filter(r => (r.kind || '已核销') === '已核销');
     const april = recs.filter(r => /-04(?:-|$)/.test(String(r.issued || '')));
     const m = new Map();
     for (const r of april) m.set(r.src, (m.get(r.src) || 0) + 1);
     console.log('april rows', april.length, 'ann', new Set(april.map(r => r.src)).size);
     console.log('top3', [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3));
     console.log('province keys', Object.keys(stats.province));
     console.log('recs.meta keys', Object.keys(d.meta));
     JS

预期：april rows=60、ann=10；top3 行数为 21/18/10；province keys 不含 url/source；recs.meta keys 不含 urls。

---

审查说明：本次为只读审查，除本报告外不改动站点源码或数据文件；矛盾的修复只给方向，不在此实施。