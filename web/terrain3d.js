/* 销号 · 浙江三维地形 —— 本地 DEM + three.js，做法参照檀溪 dist/terrain
   渲染策略：几何体只做高度，光照全部烘焙进纹理（hillshade × 县色），
   材质用无光照的 MeshBasicMaterial，保证县界锐利、明暗有立体感。 */
import * as THREE from './vendor/three.module.js';

// 两个界面各要一份地形（省图 / 县图），数据只下载一次
const CACHE = new Map();
const cached = (key, fn) => { if (!CACHE.has(key)) CACHE.set(key, fn()); return CACHE.get(key); };

export async function createTerrain(host, opts) {
  const LON0 = 118.0, LON1 = 123.0, LAT0 = 27.0, LAT1 = 31.25;
  const KX = Math.cos(((LAT0 + LAT1) / 2) * Math.PI / 180);
  const WX = 2.0;
  const WZ = WX * ((LAT1 - LAT0) / ((LON1 - LON0) * KX));
  const MAX_ELEV = 2200;
  const EXAG = 0.000065;      // 世界单位/米；z9 太扁，放大到能看出山，再高就出针状尖刺

  const NB = 384;             // 源高度场分辨率（heights-384.bin，z9）
  const N = 768;              // 几何分辨率：县页贴得很近，384 格轮廓会看出棱角
  const TC = 3072;            // 纹理 / 县索引分辨率：与 3072² 县索引 1:1
  const NC = 6144;            // NDVI / 土地利用独立网格：10 m 源烘 6144²，县页细节从这里取样

  // ---------- 高度场 ----------
  const buf = await cached('h', () => fetch('data/heights-384.bin').then((r) => r.arrayBuffer()));
  const H16 = new Uint16Array(buf);
  const raw0 = new Float32Array(NB * NB);
  for (let i = 0; i < NB * NB; i++) raw0[i] = (H16[i] / 65535) * MAX_ELEV;
  // 双线性上采样到 768：DEM 本身的信息量没变，但几何轮廓与采样不再露出 384 的台阶
  const raw = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const gx = Math.min(NB - 1.001, Math.max(0, (x + 0.5) / N * NB - 0.5));
      const gy = Math.min(NB - 1.001, Math.max(0, (y + 0.5) / N * NB - 0.5));
      const x0 = Math.floor(gx), y0 = Math.floor(gy);
      const fx = gx - x0, fy = gy - y0;
      const x1 = Math.min(NB - 1, x0 + 1), y1 = Math.min(NB - 1, y0 + 1);
      raw[y * N + x] = raw0[y0 * NB + x0] * (1 - fx) * (1 - fy) + raw0[y0 * NB + x1] * fx * (1 - fy)
        + raw0[y1 * NB + x0] * (1 - fx) * fy + raw0[y1 * NB + x1] * fx * fy;
    }
  }
  // 3×3 均值平滑一次，压掉 z9 瓦片的台阶与尖刺
  const elev = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || yy >= N || xx < 0 || xx >= N) continue;
          s += raw[yy * N + xx]; c++;
        }
      }
      elev[y * N + x] = s / c;
    }
  }

  // ---------- 县区索引底图 ----------
  // 源图 3072，与 TC 1:1：县界保持硬台阶，最近邻采样
  const [ciJson, ci] = await Promise.all([
    cached('ciJson', () => fetch('data/county-index.json').then((r) => r.json())),
    cached('ci3072', () => loadImage('data/county-index.webp?v=4').then((idxImg) => {
      const cvs = document.createElement('canvas');
      cvs.width = cvs.height = TC;
      const cx = cvs.getContext('2d', { willReadFrequently: true });
      cx.imageSmoothingEnabled = false;
      cx.drawImage(idxImg, 0, 0, TC, TC);
      const src = cx.getImageData(0, 0, TC, TC).data;
      const a = new Uint8Array(TC * TC);
      for (let i = 0; i < TC * TC; i++) a[i] = src[i * 4];
      return a;
    }))
  ]);

  // TC 坐标 -> 高度场双线性（几何与烘焙共用）
  function elevAt(px, py) {
    const gx = Math.min(N - 1.001, Math.max(0, (px + 0.5) / TC * N - 0.5));
    const gy = Math.min(N - 1.001, Math.max(0, (py + 0.5) / TC * N - 0.5));
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1);
    return (elev[y0 * N + x0] * (1 - fx) * (1 - fy) + elev[y0 * N + x1] * fx * (1 - fy)
      + elev[y1 * N + x0] * (1 - fx) * fy + elev[y1 * N + x1] * fx * fy);
  }
  const metersPerPx = (LON1 - LON0) * 111320 * KX / TC;
  const LX = -0.62, LZ = -0.78;
  const LEN = Math.hypot(LX, LZ);
  const lx = LX / LEN, lz = LZ / LEN;

  // ---------- 烘焙预计算（省图/县图共享一次） ----------
  // 1536² 逐像素跑 5 次双线性 + 光照，每次切图层都重算会卡半秒；
  // 高程、两档晕渲、坡度、县界掩码只和地形有关，算一次存起来，paint 只做查表乘色。
  const PREP = await cached('prep1536', () => {
    // 晕渲/高程查表 1536 足够：DEM 源只有 384²，1536 已 4 倍过采样，
    // 3072 逐像素算只是把首绘时间翻四倍。县页细节走 buildDetail 自己的全分辨率数组。
    const PR = 1536, P2 = PR * PR, S = TC / PR;
    const E0 = new Float32Array(P2);
    const SH22 = new Float32Array(P2);
    const SH11 = new Float32Array(P2);
    const GRAD = new Float32Array(P2);
    const shadeOf = (dzdx, dzdy) => {
      const nl = Math.hypot(dzdx, 1, dzdy);
      const dot = (-dzdx * lx + 0.55 - dzdy * lz) / (nl * Math.hypot(lx, 0.55, lz));
      return 0.58 + 0.60 * Math.max(0, Math.min(1, dot * 0.62 + 0.5));
    };
    for (let py = 0; py < PR; py++) {
      const ty = (py + 0.5) * S - 0.5;
      for (let px = 0; px < PR; px++) {
        const tx = (px + 0.5) * S - 0.5;
        const i = py * PR + px;
        const e0 = elevAt(tx, ty);
        const eL = elevAt(tx - 1, ty), eR = elevAt(tx + 1, ty);
        const eU = elevAt(tx, ty - 1), eD = elevAt(tx, ty + 1);
        E0[i] = e0;
        SH22[i] = shadeOf(2.2 * (eR - eL) / (2 * metersPerPx), 2.2 * (eD - eU) / (2 * metersPerPx));
        SH11[i] = shadeOf(1.1 * (eR - eL) / (2 * metersPerPx), 1.1 * (eD - eU) / (2 * metersPerPx));
        GRAD[i] = Math.hypot((eR - eL) / 2, (eD - eU) / 2);
      }
    }
    // 县界要保持 3072 硬台阶，单独算（纯索引比较，很快）
    const BORDER = new Uint8Array(TC * TC);
    for (let py = 0; py < TC; py++) {
      for (let px = 0; px < TC; px++) {
        const i = py * TC + px;
        const idx = ci[i];
        const rIdx = px < TC - 1 ? ci[i + 1] : idx;
        const dIdx = py < TC - 1 ? ci[i + TC] : idx;
        BORDER[i] = (rIdx !== idx || dIdx !== idx) ? 1 : 0;
      }
    }
    return { res: PR, E0, SH22, SH11, GRAD, BORDER };
  });

  // 每个网格顶点对应的县索引
  const vIdx = new Uint8Array(N * N);
  for (let gy = 0; gy < N; gy++) {
    for (let gx = 0; gx < N; gx++) {
      const px = Math.min(TC - 1, Math.floor((gx + 0.5) / N * TC));
      const py = Math.min(TC - 1, Math.floor((gy + 0.5) / N * TC));
      vIdx[gy * N + gx] = ci[py * TC + px];
    }
  }

  // 到最近县界的格距（0 = 就在界上），用于让「悬停浮起」在边界处平滑归零，
  // 否则边界顶点抬 0、内侧顶点抬 1，共享三角面会被拉成帐篷状尖角。
  const edgeDist = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) edgeDist[i] = 9;
  for (let gy = 0; gy < N; gy++) {
    for (let gx = 0; gx < N; gx++) {
      const i = gy * N + gx, c0 = vIdx[i];
      let isEdge = false;
      for (let dy = -1; dy <= 1 && !isEdge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = gy + dy, xx = gx + dx;
          if (yy < 0 || yy >= N || xx < 0 || xx >= N) { isEdge = true; break; }
          if (vIdx[yy * N + xx] !== c0) { isEdge = true; break; }
        }
      }
      if (isEdge) edgeDist[i] = 0;
    }
  }
  // 两轮松弛：格距 1、2 的顶点各得一半斜坡
  for (let pass = 0; pass < 2; pass++) {
    const next = Float32Array.from(edgeDist);
    for (let gy = 1; gy < N - 1; gy++) {
      for (let gx = 1; gx < N - 1; gx++) {
        const i = gy * N + gx;
        if (edgeDist[i] === 0) continue;
        let mn = edgeDist[i];
        for (const j of [i - N, i + N, i - 1, i + 1]) if (edgeDist[j] < mn) mn = edgeDist[j];
        next[i] = mn + 1;
      }
    }
    edgeDist.set(next);
  }
  const edgeAttr = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) edgeAttr[i] = Math.min(1, edgeDist[i] / 2.5);

  // ---------- 场景 ----------
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(host.clientWidth, host.clientHeight);
  renderer.domElement.className = 'gl';
  host.appendChild(renderer.domElement);
  // 上下文丢失（睡眠唤醒/驱动重置/显存压力）时 three 内部会重建 GL 状态，
  // 这里只负责告知用户并在恢复后强制重绘一帧，让纹理重新上传。
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (running) host.classList.add('ctxlost');
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    host.classList.remove('ctxlost');
    repaintCurrent();
  });

  const camera = new THREE.PerspectiveCamera(34, host.clientWidth / host.clientHeight, 0.01, 60);
  camera.aspect = host.clientWidth / host.clientHeight;

  const geo = new THREE.PlaneGeometry(WX, WZ, N - 1, N - 1);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  // 省界外的顶点不能直接按 0 高度落地：那会让紧贴边界的一圈三角面被拉成
  // 垂直薄片，屏幕上就是县界外侧的一排针状尖刺。改成用界内高程向外稀释几圈，
  // 边界处的高度接得上；这些顶点反正被纹理 alpha 丢掉，不会画出来。
  const hOut = Float32Array.from(elev);
  for (let pass = 0; pass < 8; pass++) {
    const prev = Float32Array.from(hOut);
    let touched = 0;
    for (let gy = 1; gy < N - 1; gy++) {
      for (let gx = 1; gx < N - 1; gx++) {
        const i = gy * N + gx;
        if (vIdx[i] !== 255) continue;
        let s = 0, c = 0;
        for (const j of [i - N, i + N, i - 1, i + 1]) {
          if (vIdx[j] === 255 && prev[j] === elev[j]) continue;  // 仍是原始值的界外邻居先跳过
          s += prev[j]; c++;
        }
        if (!c) continue;
        hOut[i] = s / c; touched++;
      }
    }
    if (!touched) break;
  }
  for (let i = 0; i < N * N; i++) pos.setY(i, hOut[i] * EXAG);
  pos.needsUpdate = true;
  // MeshBasicMaterial 不受光，法线无用；省去 ~220ms 与一份 GPU 属性
  // 悬停用：每个顶点属于哪个县（0..90，255 = 省界外）
  const countyAttr = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) countyAttr[i] = vIdx[i];
  geo.setAttribute('aCounty', new THREE.BufferAttribute(countyAttr, 1));
  geo.setAttribute('aEdge', new THREE.BufferAttribute(edgeAttr, 1));
  // 同市判断：adcode 前 4 位即地级市（3301 杭州 / 3303 温州 …）
  const cityKey = ciJson.map((r) => (r ? parseFloat(String(r[0]).slice(0, 4)) : 0));
  const cityAttr = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) cityAttr[i] = vIdx[i] === 255 ? 0 : cityKey[vIdx[i]];
  geo.setAttribute('aCity', new THREE.BufferAttribute(cityAttr, 1));

  const texData = new Uint8Array(TC * TC * 4);
  const tex = new THREE.DataTexture(texData, TC, TC, THREE.RGBAFormat);
  // 栅格第 0 行是北边，而 PlaneGeometry 北侧顶点的 uv.y=1 —— 必须翻过来，
  // 否则省图看着只是「颜色块位置略偏」，县图贴到单个县时整块地对不上色。
  tex.flipY = true;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const hoverU = {
    uHover: { value: 0 },      // 当前悬停的县索引，0 = 无
    uHoverCity: { value: 0 },  // 悬停县的地级市码（adcode 前 4 位）
    uLift: { value: 0 },       // 0..1 缓动进度
    uDim: { value: 1 },        // 非悬停县的亮度系数
    uSolo: { value: 0 },       // 县页：只留这个县，其余县片元直接丢弃
    uMode: { value: 0 }        // 0 = 全省（悬停高亮）/ 1 = 县页（只描这一个县）
  };
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.5 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHover = hoverU.uHover;
    shader.uniforms.uHoverCity = hoverU.uHoverCity;
    shader.uniforms.uLift = hoverU.uLift;
    shader.uniforms.uDim = hoverU.uDim;
    shader.uniforms.uSolo = hoverU.uSolo;
    shader.uniforms.uMode = hoverU.uMode;
    shader.vertexShader = [
      'attribute float aCounty;',
      'attribute float aEdge;',
      'attribute float aCity;',
      'uniform float uHover;',
      'uniform float uLift;',
      'varying float vCounty;',
      'varying float vCity;',
      shader.vertexShader
    ].join('\n').replace('#include <begin_vertex>', [
      '#include <begin_vertex>',
      'vCounty = aCounty;',
      'vCity = aCity;',
      'float ramp = aEdge * aEdge * (3.0 - 2.0 * aEdge);',
      // 微浮起：整块沿 Y 抬一点，山越高抬得越明显，形成「一块浮起的浮雕」

    ].join('\n'));
    shader.fragmentShader = [
      'uniform float uHover;',
      'uniform float uHoverCity;',
      'uniform float uDim;',
      'uniform float uSolo;',
      'uniform float uMode;',
      'varying float vCounty;',
      'varying float vCity;',
      shader.fragmentShader
    ].join('\n').replace('#include <dithering_fragment>', [
      '#include <dithering_fragment>',
      // 县页的形状交给纹理 alpha（1536 栅格 + 双线性），不再用 vCounty 二元丢弃：
      // vCounty 是逐顶点插值的，边界只能是几何格的台阶，贴到一个县上就是锯齿
      'if (uSolo > 0.5 && gl_FragColor.a < 0.02) discard;',
      'float hc = uHover - 1.0;',
      'float hov = step(0.5, uHover) * (1.0 - step(0.5, uMode));',
      'float mine = step(0.5, 1.0 - abs(vCounty - hc));',
      // 同市浅灰、异市深灰：去饱和程度与压暗各分两档
      'float sameCity = step(0.5, 1.0 - abs(vCity - uHoverCity));',
      'float grayAmt = mix(0.90, 0.45, sameCity);',
      'float dim = mix(0.60, 0.92, sameCity);',
      'float lum = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));',
      'vec3 grayed = mix(gl_FragColor.rgb, vec3(lum), grayAmt) * dim;',
      'gl_FragColor.rgb = mix(gl_FragColor.rgb, grayed, hov * (1.0 - mine));',
      'gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 1.10 + vec3(0.02, 0.017, 0.012), hov * mine);'
    ].join('\n'));
  };
  mat.onBeforeCompile = ((prev) => (shader) => {
    prev(shader);
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', [
      '#include <project_vertex>',
      'gl_Position = projectionMatrix * (modelViewMatrix * vec4(transformed, 1.0));'
    ].join('\n'));
  })(mat.onBeforeCompile);
  const mesh = new THREE.Mesh(geo, mat);
  scene.add(mesh);

  // 周边平面示意（邻省白底 / 海蓝 / 黑色虚线省界 / 蓝色河流），县页隐藏
  const surround = new THREE.Group();
  scene.add(surround);

  // ---------- 上色 + hillshade 烘焙 ----------
  const SEA = [223, 231, 236];
  const OUT = [243, 241, 234];
  const NONE = [201, 203, 197];
  const PAPER = [247, 245, 240];

  // ---------- 多图层 ----------
  // 四层共用同一次 bake：底色由 layer 决定，晕渲（shade）永远最后乘上去。
  // 这样四层看起来是同一块地形在换「皮肤」，不是四张互不相干的图。
  let curLayer = 'count';
  let ndviData = null;   // {res, data}：解码数组自带分辨率，取样按 res 换算
  let ndviYear = 2026;
  let ndviLod = -1;
  let ndviTok = 0;
  // 记住最后一次上色用的 countyAt 与 opts：切图层时用它原样重绘一次，
  // 不用让 app.js 再跑一遍自己的 repaint 逻辑（否则两边会各画一次）
  let lastCountyAt = () => NONE;
  let lastOpts = null;
  // NDVI 三层金字塔：L0 512² webp（播放/拖杆，九年预载约 1MB）；
  // L1 1536² webp（省图静止）；L2 1024² 瓦片（县页放大，只取视野 bbox 相交的几块）。
  // 旧做法每年解码 6144²≈151MB 数组，0.5s/年的播放根本追不上，只能看到首尾两帧。
  const ndviLoMem = new Map();
  const ndviMidMem = new Map();
  function ndviDecode(im, res) {
    const c = document.createElement('canvas');
    c.width = c.height = res;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0, res, res);
    return { res, data: g.getImageData(0, 0, res, res).data };
  }
  const ndviLoadLo = (y) => {
    if (ndviLoMem.has(y)) return Promise.resolve(ndviLoMem.get(y));
    return loadImage('data/layer-ndvi-' + y + '-lo.webp?v=8')
      .then((im) => { const d = ndviDecode(im, 512); ndviLoMem.set(y, d); return d; });
  };
  // 播放前把九年 L0 全部解码进内存：播放时只换指针＋重绘，不再逐年等网络，
  // 否则慢网下中间帧永远追不上，只看得到首尾两帧。
  const preloadNdviLo = (years) => Promise.all((years || []).map((y) => ndviLoadLo(y).catch(() => null)));
  const ndviLoadMid = (y) => {
    if (ndviMidMem.has(y)) return Promise.resolve(ndviMidMem.get(y));
    return loadImage('data/layer-ndvi-' + y + '-mid.webp?v=8')
      .catch(() => loadImage('data/layer-ndvi-' + y + '.png?v=8'))
      .then((im) => {
        const d = ndviDecode(im, Math.min(1536, im.naturalWidth || 1536));
        ndviMidMem.set(y, d);
        if (ndviMidMem.size > 2) ndviMidMem.delete(ndviMidMem.keys().next().value);
        return d;
      });
  };
  let tileCv = null;
  async function ndviLoadTiles(y, b) {
    if (!b) return null;
    const man = await fetch('data/ndvi-tiles-' + y + '.json?v=2')
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!man) return null;
    const G = man.grid, cell = NC / G;
    const x0 = Math.max(0, Math.floor(b.x0 / TC * G)), x1 = Math.min(G - 1, Math.floor(b.x1 / TC * G));
    const y0 = Math.max(0, Math.floor(b.z0 / TC * G)), y1 = Math.min(G - 1, Math.floor(b.z1 / TC * G));
    if (!tileCv) { tileCv = document.createElement('canvas'); tileCv.width = tileCv.height = NC; }
    const g = tileCv.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, NC, NC);
    const jobs = [];
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) jobs.push([tx, ty]);
    await Promise.all(jobs.map(([tx, ty]) =>
      loadImage('data/tiles/ndvi-' + y + '/' + tx + '-' + ty + '.webp?v=8')
        .then((im) => { g.drawImage(im, tx * cell, ty * cell, cell, cell); }).catch(() => {})));
    return { res: NC, data: g.getImageData(0, 0, NC, NC).data };
  }
  // 双线性取样：gx/gy 是 TC 网格坐标，按当前 LOD 分辨率换算
  const NDVI_S = [0, 0, 0];
  function ndviAt(gx, gy) {
    const d = ndviData;
    const arr = d.data;
    const R = d.res, S = R / TC;
    const nx = Math.min(R - 1.001, Math.max(0, gx * S - 0.5));
    const ny = Math.min(R - 1.001, Math.max(0, gy * S - 0.5));
    const x0 = Math.floor(nx), y0 = Math.floor(ny);
    const fx = nx - x0, fy = ny - y0;
    const x1 = Math.min(R - 1, x0 + 1), y1 = Math.min(R - 1, y0 + 1);
    const k00 = (y0 * R + x0) * 4, k10 = (y0 * R + x1) * 4;
    const k01 = (y1 * R + x0) * 4, k11 = (y1 * R + x1) * 4;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy, w11 = fx * fy;
    const a = arr[k00 + 3] * w00 + arr[k10 + 3] * w10 + arr[k01 + 3] * w01 + arr[k11 + 3] * w11;
    if (a <= 8) { NDVI_S[0] = 214; NDVI_S[1] = 214; NDVI_S[2] = 206; return NDVI_S; }
    for (let c = 0; c < 3; c++) {
      NDVI_S[c] = arr[k00 + c] * w00 + arr[k10 + c] * w10 + arr[k01 + c] * w01 + arr[k11 + c] * w11;
    }
    return NDVI_S;
  }
  // fast=true（播放/拖杆）只用 L0；静止省图升 L1；县页放大升 L2 瓦片
  async function setNdviYear(y, fast) {
    y = Math.max(2018, Math.min(2026, y || 2026));
    const want = fast ? 0 : (soloAd ? 2 : 1);
    if (y === ndviYear && ndviData && ndviLod === want) return;
    ndviYear = y;
    const tok = ++ndviTok;
    let d = null;
    if (want === 0) d = await ndviLoadLo(y).catch(() => null);
    else if (want === 2) d = await ndviLoadTiles(y, bboxOf(soloAd)).catch(() => null);
    if (!d && want !== 0) d = await ndviLoadMid(y).catch(() => null);
    if (!d) d = await ndviLoadLo(y).catch(() => null);
    if (tok !== ndviTok || !d) return;   // 播放快速切年时，只认最后一次请求
    ndviData = d;
    ndviLod = want;
    if (curLayer === 'ndvi') repaintCurrent();
  }

  // 土地利用（ESA WorldCover 2021，静态不随年份）：解码成类别网格，最近邻取样
  const LU_PAL = [[58, 110, 64], [168, 196, 120], [222, 201, 126], [188, 110, 102],
                  [214, 205, 188], [169, 198, 216], [126, 178, 168], [220, 214, 200]];
  const NS = NC / TC;
  let luClass = null;
  function loadLanduse() {
    if (luClass) return Promise.resolve(luClass);
    return loadImage('data/layer-landuse.webp?v=4').then((im) => {
      const c = document.createElement('canvas');
      c.width = c.height = NC;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = false;
      g.drawImage(im, 0, 0, NC, NC);
      const d = g.getImageData(0, 0, NC, NC).data;
      const cls = new Uint8Array(NC * NC);
      const pal = new Map(LU_PAL.map((p, i) => [(p[0] << 16) | (p[1] << 8) | p[2], i]));
      for (let i = 0; i < cls.length; i++) {
        const k = i * 4;
        cls[i] = d[k + 3] <= 8 ? 255 : (pal.get((d[k] << 16) | (d[k + 1] << 8) | d[k + 2]) ?? 7);
      }
      luClass = cls;
      return cls;
    }).catch(() => null);
  }
  const LU_S = [0, 0, 0];
  function luAt(gx, gy) {
    const nx = Math.min(NC - 1, Math.max(0, Math.round(gx * NS - 0.5)));
    const ny = Math.min(NC - 1, Math.max(0, Math.round(gy * NS - 0.5)));
    const c = luClass[ny * NC + nx];
    if (c === 255) { LU_S[0] = 214; LU_S[1] = 214; LU_S[2] = 206; }
    else { const p = LU_PAL[c]; LU_S[0] = p[0]; LU_S[1] = p[1]; LU_S[2] = p[2]; }
    return LU_S;
  }

  // 水体掩码（与县索引同线性投影）：所有图层水体一律海蓝，不吞进县色
  const WATER_RGB = [169, 198, 216];
  let waterData = null;
  function loadWater() {
    return loadImage('data/water-mask.webp?v=4').then((im) => {
      const c = document.createElement('canvas');
      c.width = c.height = TC;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = false;
      g.drawImage(im, 0, 0, TC, TC);
      const d = g.getImageData(0, 0, TC, TC).data;
      const w = new Uint8Array(TC * TC);
      for (let i = 0; i < w.length; i++) w[i] = d[i * 4] > 127 ? 1 : 0;
      waterData = w;
      return w;
    }).catch(() => null);
  }
  // 水体延到空闲时再加载：避免首屏二次全量 paint+纹理上传
  const loadWaterIdle = () => loadWater().then((w) => { if (w) repaintCurrent(); });
  if (window.requestIdleCallback) window.requestIdleCallback(loadWaterIdle);
  else setTimeout(loadWaterIdle, 350);

  // 海拔分层设色：低山是淡绿，中海拔转黄褐，高山到赭红
  const ELEV_STOPS = [
    [0, [240, 244, 232]], [60, [226, 236, 205]], [180, [201, 220, 172]],
    [350, [216, 214, 156]], [600, [217, 190, 124]], [900, [201, 152, 94]],
    [1300, [176, 116, 74]], [1750, [146, 86, 60]], [2200, [110, 58, 45]]
  ];
  function elevColor(e) {
    for (let i = 1; i < ELEV_STOPS.length; i++) {
      if (e <= ELEV_STOPS[i][0]) {
        const a = ELEV_STOPS[i - 1], b = ELEV_STOPS[i];
        const t = (e - a[0]) / (b[0] - a[0]);
        return [a[1][0] + (b[1][0] - a[1][0]) * t,
                a[1][1] + (b[1][1] - a[1][1]) * t,
                a[1][2] + (b[1][2] - a[1][2]) * t];
      }
    }
    return ELEV_STOPS[ELEV_STOPS.length - 1][1];
  }

  function paint(countyAt, opts) {
    const o = opts || {};
    if (countyAt) lastCountyAt = countyAt;
    if (opts) lastOpts = opts;
    const layer = o.layer || curLayer;
    const skipBorder = !!o.skipBorder;
    const only = o.only || null;   // 县页：只留这一个县，其余整片透明
    const onlyCol = only ? countyAt(String(only)) : null;
    const ring = onlyCol ? (Array.isArray(onlyCol) ? onlyCol : onlyCol.col) : null;
    const cbuf = new Map();
    // 等高线：100 米一根细线，500 米一根粗线（计曲线）
    const CIV = 100, CIV_INDEX = 500;
    const PS = TC / PREP.res;
    for (let py = 0; py < TC; py++) {
      const prow = ((py / PS) | 0) * PREP.res;
      for (let px = 0; px < TC; px++) {
        const i = py * TC + px;
        const pi = prow + ((px / PS) | 0);
        const k = i * 4;
        const idx = ci[i];
        let col, shade = 1;
        let alpha = 255;
        let emphasize = 0;
        if (idx === 255) {
          texData[k] = 0; texData[k + 1] = 0; texData[k + 2] = 0; texData[k + 3] = 0;
          continue;
        }
        const row = ciJson[idx];
        const ad = row ? row[0] : null;
        const isTarget = !only || ad === only;

        // ---- 底色：按图层取 ----
        const e0 = PREP.E0[pi];
        const isW = !!(waterData && waterData[i]);
        if (isW) {
          col = WATER_RGB;
        } else if (layer === 'landuse' && luClass) {
          col = luAt(px + 0.5, py + 0.5);
        } else if (layer === 'ndvi' && ndviData) {
          col = ndviAt(px + 0.5, py + 0.5);
        } else if (layer === 'elev') {
          col = elevColor(e0);
          // 海拔·等高线合一：设色略调淡，保证等高线不被色带吃掉
          col = [col[0] * 0.75 + PAPER[0] * 0.25,
                 col[1] * 0.75 + PAPER[1] * 0.25,
                 col[2] * 0.75 + PAPER[2] * 0.25];
        } else {
          if (!cbuf.has(ad)) {
            const v = countyAt(ad);
            cbuf.set(ad, Array.isArray(v) ? { col: v, emphasis: 0 } : (v || { col: NONE, emphasis: 0 }));
          }
          const spec = cbuf.get(ad);
          col = spec.col;
          emphasize = spec.emphasis;
        }

        // 县页的形状由纹理 alpha 决定：vCounty 是逐顶点插值的，
        // 边界只能是 384 格的台阶，贴到一个县上就是一圈锯齿。
        // 界外像素仍写目标县的颜色（alpha=0），双线性采样在边界上
        // 融的是同一种颜色、只有透明度渐变 —— 边缘是干净的抗锯齿，不是一圈灰边
        if (!isTarget) {
          alpha = 0;
          if (ring) col = ring;
        }

        // ---- 晕渲（预计算查表） ----
        if (!isW && layer !== 'landuse') shade = layer === 'elev' ? PREP.SH11[pi] : PREP.SH22[pi];

        // ---- 等高线 ----
        if (layer === 'elev') {
          // 像素到最近一条等高线的距离 ≈ 高差 / 该处坡度（米/像素）
          const grad = PREP.GRAD[pi];
          if (grad > 0.02) {
            const near = Math.round(e0 / CIV) * CIV;
            const dPx = Math.abs(e0 - near) / grad;
            if (dPx < 0.75) {
              const isIdx = Math.abs(near % CIV_INDEX) < 1;
              const t = Math.max(0, 1 - dPx / 0.75);
              const ink = isIdx ? 0.62 : 0.34;
              const w = ink * Math.min(1, t * 1.35) * (isIdx ? 1 : 0.8);
              col = [col[0] * (1 - w) + 66 * w, col[1] * (1 - w) + 56 * w, col[2] * (1 - w) + 46 * w];
            }
          }
        }

        // 县界：与右/下邻像素索引不同则压暗，形成 1px 细线
        // 县页跳过：那里整屏只有一个县，县界细线反而会在边缘糊出一圈黑，
        // 边界交给 hlGeo 的墨线去画
        // 专题图层上界要更轻，否则彩色的图被一圈黑框切碎
        if (idx !== 255 && !skipBorder && !isW && PREP.BORDER[i]) {
          const base = layer === 'count' ? (emphasize ? 0.46 : 0.80) : 0.88;
          shade *= base;
        }
        texData[k] = Math.min(255, col[0] * shade);
        texData[k + 1] = Math.min(255, col[1] * shade);
        texData[k + 2] = Math.min(255, col[2] * shade);
        texData[k + 3] = alpha;
      }
    }
    tex.needsUpdate = true;
  }

  // ---------- 县页细节纹理 ----------
  // 一个县在全省 1536 纹理里只占几百像素，放大到整屏必然糊。
  // solo 模式按县 bbox 裁切重新烘一张 1536²：晕渲 / 等高线 / 县界都按
  // 细节分辨率重算，相当于把县页分辨率提高约 5 倍。预计算只留当前县一份。
  const DT = 3072;
  let detail = null;
  function buildDetail(ad) {
    const b = bboxOf(ad);
    if (!b) return null;
    const padX = (b.x1 - b.x0) * 0.05 + 2, padY = (b.z1 - b.z0) * 0.05 + 2;
    const X0 = Math.max(0, b.x0 - padX), X1 = Math.min(TC - 1, b.x1 + padX);
    const Y0 = Math.max(0, b.z0 - padY), Y1 = Math.min(TC - 1, b.z1 + padY);
    const su = (X1 - X0) / TC, sv = (Y1 - Y0) / TC;
    const gscale = (X1 - X0) / DT;
    const mpp = su * (LON1 - LON0) * 111320 * KX / DT;
    const T2 = DT * DT;
    const E0 = new Float32Array(T2), SH22 = new Float32Array(T2), SH11 = new Float32Array(T2);
    const GRAD = new Float32Array(T2), BORDER = new Uint8Array(T2), CI = new Uint8Array(T2);
    const shadeOf = (dzdx, dzdy) => {
      const nl = Math.hypot(dzdx, 1, dzdy);
      const dot = (-dzdx * lx + 0.55 - dzdy * lz) / (nl * Math.hypot(lx, 0.55, lz));
      return 0.58 + 0.60 * Math.max(0, Math.min(1, dot * 0.62 + 0.5));
    };
    for (let py = 0; py < DT; py++) {
      const gy = Y0 + (py + 0.5) / DT * (Y1 - Y0);
      const cy0 = Math.min(TC - 1, Math.floor(gy));
      const ry = Math.min(TC - 1, Math.floor(gy + gscale));
      for (let px = 0; px < DT; px++) {
        const gx = X0 + (px + 0.5) / DT * (X1 - X0);
        const i = py * DT + px;
        const e0 = elevAt(gx, gy);
        const eL = elevAt(gx - gscale, gy), eR = elevAt(gx + gscale, gy);
        const eU = elevAt(gx, gy - gscale), eD = elevAt(gx, gy + gscale);
        E0[i] = e0;
        SH22[i] = shadeOf(2.2 * (eR - eL) / (2 * mpp), 2.2 * (eD - eU) / (2 * mpp));
        SH11[i] = shadeOf(1.1 * (eR - eL) / (2 * mpp), 1.1 * (eD - eU) / (2 * mpp));
        GRAD[i] = Math.hypot((eR - eL) / 2, (eD - eU) / 2);
        const cx0 = Math.min(TC - 1, Math.floor(gx));
        const rx = Math.min(TC - 1, Math.floor(gx + gscale));
        const idx = ci[cy0 * TC + cx0];
        CI[i] = idx;
        BORDER[i] = (ci[cy0 * TC + rx] !== idx || ci[ry * TC + cx0] !== idx) ? 1 : 0;
      }
    }
    const data = new Uint8Array(T2 * 4);
    const t = new THREE.DataTexture(data, DT, DT, THREE.RGBAFormat);
    t.flipY = true;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = THREE.SRGBColorSpace;
    // 细节纹理只覆盖 bbox：把全省 uv 映射进 [0,1]，v 方向因 flipY 从南边起算
    t.repeat.set(1 / su, 1 / sv);
    t.offset.set(-X0 / TC / su, -(1 - Y1 / TC) / sv);
    t.needsUpdate = true;
    return { ad: String(ad), data, tex: t, E0, SH22, SH11, GRAD, BORDER, CI, X0, X1, Y0, Y1, mpp };
  }

  function paintDetail(countyAt, opts) {
    const D = detail;
    if (!D) return paint(countyAt, opts);
    const o = opts || {};
    if (countyAt) lastCountyAt = countyAt;
    if (opts) lastOpts = opts;
    const layer = o.layer || curLayer;
    const only = D.ad;
    const onlyCol = countyAt ? countyAt(only) : null;
    const ring = onlyCol ? (Array.isArray(onlyCol) ? onlyCol : onlyCol.col) : null;
    const cbuf = new Map();
    const CIV = 100, CIV_INDEX = 500;
    const gradMin = 6.3e-5 * D.mpp;   // 与全省图同一坡度阈值，换算到细节像素
    const { data, E0, SH22, SH11, GRAD, BORDER, CI, X0, X1, Y0, Y1 } = D;
    for (let py = 0; py < DT; py++) {
      const gy = Y0 + (py + 0.5) / DT * (Y1 - Y0);
      for (let px = 0; px < DT; px++) {
        const i = py * DT + px, k = i * 4;
        const idx = CI[i];
        let col, shade = 1, alpha = 255, emphasize = 0;
        if (idx === 255) { data[k + 3] = 0; continue; }
        const row = ciJson[idx];
        const ad = row ? row[0] : null;
        const e0 = E0[i];
        const gx = X0 + (px + 0.5) / DT * (X1 - X0);
        const wI = waterData ? waterData[Math.min(TC - 1, Math.floor(gy)) * TC + Math.min(TC - 1, Math.floor(gx))] : 0;
        if (wI) {
          col = WATER_RGB;
        } else if (layer === 'landuse' && luClass) {
          col = luAt(gx, gy);
        } else if (layer === 'ndvi' && ndviData) {
          col = ndviAt(gx, gy);
        } else if (layer === 'elev') {
          col = elevColor(e0);
          col = [col[0] * 0.75 + PAPER[0] * 0.25,
                 col[1] * 0.75 + PAPER[1] * 0.25,
                 col[2] * 0.75 + PAPER[2] * 0.25];
        } else {
          if (!cbuf.has(ad)) {
            const v = countyAt(ad);
            cbuf.set(ad, Array.isArray(v) ? { col: v, emphasis: 0 } : (v || { col: NONE, emphasis: 0 }));
          }
          const spec = cbuf.get(ad);
          col = spec.col;
          emphasize = spec.emphasis;
        }
        if (ad !== only) { alpha = 0; if (ring) col = ring; }
        if (!wI && layer !== 'landuse') shade = layer === 'elev' ? SH11[i] : SH22[i];
        if (layer === 'elev') {
          const grad = GRAD[i];
          if (grad > gradMin) {
            const near = Math.round(e0 / CIV) * CIV;
            const dPx = Math.abs(e0 - near) / grad;
            if (dPx < 0.75) {
              const isIdx = Math.abs(near % CIV_INDEX) < 1;
              const t = Math.max(0, 1 - dPx / 0.75);
              const ink = isIdx ? 0.62 : 0.34;
              const w = ink * Math.min(1, t * 1.35) * (isIdx ? 1 : 0.8);
              col = [col[0] * (1 - w) + 66 * w, col[1] * (1 - w) + 56 * w, col[2] * (1 - w) + 46 * w];
            }
          }
        }
        if (!o.skipBorder && BORDER[i] && !wI) shade *= 0.88;
        data[k] = Math.min(255, col[0] * shade);
        data[k + 1] = Math.min(255, col[1] * shade);
        data[k + 2] = Math.min(255, col[2] * shade);
        data[k + 3] = alpha;
      }
    }
    D.tex.needsUpdate = true;
  }
  const repaintCurrent = () => {
    const o = Object.assign({}, lastOpts, { layer: curLayer });
    if (detail && soloAd && detail.ad === soloAd) paintDetail(lastCountyAt, o);
    else paint(lastCountyAt, o);
  };

  // ---------- 悬停白边：县界线段，屏幕空间加宽 ----------
  // 做法同檀溪 zone-highlight：预生成线段，两遍渲染（核心 2.2px + 辉光 8px），只切 uniform。
  const HL_VERT = [
    'attribute float aSide;',
    'attribute float aEnd;',
    'attribute float aLen;',
    'attribute vec3 aDir;',
    'attribute float aCounty;',
    'uniform float uHover;',
    'uniform float uWidth;',
    'uniform vec2 uResolution;',
    'uniform float uLift;',
    'varying float vKeep;',
    'void main() {',
    '  vKeep = (uHover > 0.5 && abs(aCounty - (uHover - 1.0)) < 0.5) ? 1.0 : 0.0;',
    '  float lift = uLift * vKeep;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  mv.y += 0.0;',
    '  mv.z += 0.020;',
    '  vec4 clip = projectionMatrix * mv;',
    '  vec3 q = position + aDir * aLen;',
    '  vec4 mv2 = modelViewMatrix * vec4(q, 1.0);',
    '  mv2.y += 0.0;',
    '  mv2.z += 0.020;',
    '  vec4 clip2 = projectionMatrix * mv2;',
    '  vec2 s0 = clip.xy / max(clip.w, 1e-4);',
    '  vec2 s1 = clip2.xy / max(clip2.w, 1e-4);',
    '  vec2 dv = s1 - s0;',
    '  float L = length(dv);',
    '  vec2 d = L > 1e-6 ? dv / L : vec2(1.0, 0.0);',
    '  vec2 n = vec2(-d.y, d.x);',
    '  vec2 off = (n * aSide + d * aEnd) * (uWidth * 0.5) * (2.0 / uResolution) * clip.w;',
    '  clip.xy += off;',
    '  gl_Position = clip;',
    '}'
  ].join('\n');
  const HL_FRAG = [
    'uniform vec3 uColor;',
    'uniform float uOpacity;',
    'varying float vKeep;',
    'void main() {',
    '  if (vKeep < 0.5 || uOpacity <= 0.001) discard;',
    '  gl_FragColor = vec4(uColor, uOpacity);',
    '}'
  ].join('\n');

  // 与 PlaneGeometry 三角化一致的地表高度：面是三点线性插值，不是双线性。
  // 用双线性会让线在山脊处时而高于面、时而沉到面下，被深度裁成一段一段。
  function surfAt(px, py) {
    const gx = Math.min(N - 1.0001, Math.max(0, (px + 0.5) / TC * N - 0.5));
    const gy = Math.min(N - 1.0001, Math.max(0, (py + 0.5) / TC * N - 0.5));
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1);
    const ha = elev[y0 * N + x0], hb = elev[y1 * N + x0];
    const hc = elev[y1 * N + x1], hd = elev[y0 * N + x1];
    // PlaneGeometry 的对角线是 b-d，即 fx+fy=1
    return (fx + fy <= 1)
      ? ha + (hd - ha) * fx + (hb - ha) * fy
      : hc + (hb - hc) * (1 - fx) + (hd - hc) * (1 - fy);
  }

  // TC 像素坐标 -> 世界坐标；高度取该处地表（略微抬高避免与地面 z-fighting）
  const wxOf = (px) => (px / TC) * WX - WX / 2;
  const wzOf = (py) => (py / TC) * WZ - WZ / 2;
  const hyOf = (px, py) => surfAt(px, py) * EXAG + 0.0022;

  // ---------- 周边平面：不 3D，一张贴在 y≈0 下方的示意图 ----------
  cached('surround', () => Promise.all([
    loadImage('data/surround.png?v=3'),
    fetch('data/surround-lines.json?v=3').then((r) => r.json())
  ])).then(([im, sj]) => {
    const [ex0, ex1, ey0, ey1] = sj.meta.ext;
    const SX = (lon) => (lon - 120.5) * (WX / 5);
    const SZ = (lat) => (29.125 - lat) * (WZ / 4.25);
    const pg = new THREE.PlaneGeometry((ex1 - ex0) * WX / 5, (ey1 - ey0) * WZ / 4.25);
    pg.rotateX(-Math.PI / 2);
    const st = new THREE.Texture(im);
    st.flipY = true;
    st.colorSpace = THREE.SRGBColorSpace;
    st.anisotropy = renderer.capabilities.getMaxAnisotropy();
    st.needsUpdate = true;
    const plane = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: st }));
    plane.position.set(SX((ex0 + ex1) / 2), -0.004, SZ((ey0 + ey1) / 2));
    plane.renderOrder = -1;
    surround.add(plane);
    // 浙江省界内的线划贴到地形表面，界外落在平面上
    const drapeY = (lon, lat) => {
      const px = (lon - 118) / 5 * (TC - 1), py = (31.25 - lat) / 4.25 * (TC - 1);
      if (px >= 0 && px < TC && py >= 0 && py < TC && ci[Math.floor(py) * TC + Math.floor(px)] !== 255) {
        return surfAt(px, py) * EXAG + 0.0028;
      }
      return -0.002;
    };
    const borderMat = new THREE.LineDashedMaterial({ color: 0x2a241c, dashSize: 0.028, gapSize: 0.018, transparent: true, opacity: 0.85 });
    for (const ring of sj.borders) {
      const pts = ring.map(([lon, lat]) => new THREE.Vector3(SX(lon), drapeY(lon, lat), SZ(lat)));
      const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), borderMat);
      ln.computeLineDistances();
      surround.add(ln);
    }
    const riverMat = new THREE.LineBasicMaterial({ color: 0x2c6fa8, transparent: true, opacity: 0.85 });
    for (const r of sj.rivers) {
      const pts = r.pts.map(([lon, lat]) => new THREE.Vector3(SX(lon), drapeY(lon, lat) + 0.0006, SZ(lat)));
      surround.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), riverMat));
    }
  }).catch(() => {});

  // 县界描边几何：用 geojson 的真实边界折线，而不是光栅县界。
  // 768 网格的县界是「像素台阶」，每段只有 1px 长且方向直角跳变，
  // 屏幕空间加宽后每级台阶之间会留下 V 形缺口 —— 看上去就是断虚线。
  const hlPos = [], hlSide = [], hlEnd = [], hlLen = [], hlDir = [], hlZone = [], hlIndex = [];
  let hlBase = 0;
  function pushSeg(x0, z0, y0, x1, z1, y1, owner) {
    const ux = x1 - x0, uz = z1 - z0;
    const len = Math.hypot(ux, uz);
    if (len < 1e-6) return;
    const dx = ux / len, dz = uz / len;
    const quad = [[x0, y0, z0, -1, -1], [x0, y0, z0, 1, -1], [x1, y1, z1, 1, 1], [x1, y1, z1, -1, 1]];
    for (const q of quad) {
      hlPos.push(q[0], q[1], q[2]);
      hlSide.push(q[3]);
      hlEnd.push(q[4]);
      hlLen.push(len);
      hlDir.push(dx, 0, dz);
      hlZone.push(owner);
    }
    hlIndex.push(hlBase, hlBase + 1, hlBase + 2, hlBase, hlBase + 2, hlBase + 3);
    hlBase += 4;
  }
  // 经纬度 -> 光栅像素坐标（与 bake_county.py 完全一致），再走 wxOf/wzOf
  const PX_OF = (lon) => (lon - 118.0) / (123.0 - 118.0) * (TC - 1);
  const PY_OF = (lat) => (31.25 - lat) / (31.25 - 27.0) * (TC - 1);
  function buildEdgesFromGeo(gj) {
    const byCode = new Map();
    for (let i = 0; i < ciJson.length; i++) byCode.set(ciJson[i][0], i);
    for (const f of gj.features) {
      const idx = byCode.get(String(f.properties.adcode));
      if (idx === undefined) continue;
      const g = f.geometry;
      const polys = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
      for (const poly of polys) {
        for (const ring of poly) {
          for (let k = 0; k < ring.length - 1; k++) {
            const ax = PX_OF(ring[k][0]), ay = PY_OF(ring[k][1]);
            const bx = PX_OF(ring[k + 1][0]), by = PY_OF(ring[k + 1][1]);
            pushSeg(wxOf(ax), wzOf(ay), hyOf(ax, ay),
                    wxOf(bx), wzOf(by), hyOf(bx, by), idx);
          }
        }
      }
    }
  }
  const hlGeo = new THREE.BufferGeometry();
  hlGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  hlGeo.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(0), 1));
  hlGeo.setAttribute('aEnd', new THREE.BufferAttribute(new Float32Array(0), 1));
  hlGeo.setAttribute('aLen', new THREE.BufferAttribute(new Float32Array(0), 1));
  hlGeo.setAttribute('aDir', new THREE.BufferAttribute(new Float32Array(0), 3));
  hlGeo.setAttribute('aCounty', new THREE.BufferAttribute(new Float32Array(0), 1));
  const applyEdges = () => {
    hlGeo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(hlPos), 3));
    hlGeo.setAttribute('aSide', new THREE.BufferAttribute(Float32Array.from(hlSide), 1));
    hlGeo.setAttribute('aEnd', new THREE.BufferAttribute(Float32Array.from(hlEnd), 1));
    hlGeo.setAttribute('aLen', new THREE.BufferAttribute(Float32Array.from(hlLen), 1));
    hlGeo.setAttribute('aDir', new THREE.BufferAttribute(Float32Array.from(hlDir), 3));
    hlGeo.setAttribute('aCounty', new THREE.BufferAttribute(Float32Array.from(hlZone), 1));
    hlGeo.setIndex(hlIndex);
    hlGeo.computeBoundingSphere();
  };
  cached('geojson', () => fetch('data/county.min.geojson').then((r) => r.json()))
    .then((gj) => { buildEdgesFromGeo(gj); applyEdges(); })
    .catch(() => {});

  const hlUniforms = {
    uHover: hoverU.uHover,
    uResolution: { value: new THREE.Vector2(host.clientWidth, host.clientHeight) },
    uColor: { value: new THREE.Color('#ffffff') }
  };
  const hlMats = [];
  function hlPass(px, alpha, hex) {
    const m = new THREE.ShaderMaterial({
      vertexShader: HL_VERT,
      fragmentShader: HL_FRAG,
      uniforms: {
        uHover: hlUniforms.uHover,
        uResolution: hlUniforms.uResolution,
        uColor: { value: new THREE.Color(hex || '#ffffff') },
        uLift: hoverU.uLift,
        uWidth: { value: px },
        uOpacity: { value: 0 }
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    m.userData.alpha = alpha;
    hlMats.push(m);
    const mesh = new THREE.Mesh(hlGeo, m);
    mesh.renderOrder = 10;
    mesh.frustumCulled = false;
    return mesh;
  }
  const hlGroup = new THREE.Group();
  hlGroup.add(hlPass(11.0, 0.13, '#fffdf7'), hlPass(5.0, 0.55, '#fffdf7'), hlPass(2.4, 1.0, '#2a241c'));
  scene.add(hlGroup);

  // ---------- 相机轨道 ----------
  // 进场必须是「摆正的正北朝上俯视图」：pitch 取接近 π/2（真取 π/2 会与 up 向量共线，
  // lookAt 退化、画面会随机翻滚），1.42 rad ≈ 81°，肉眼看就是俯视，且南北朝上不歪。
  const TOP_PITCH = 1.42;
  const PITCH_MIN = 0.72, PITCH_MAX = 1.50;
  const view = { yaw: 0, pitch: TOP_PITCH, dist: 2.6, target: new THREE.Vector3(0, 0, 0) };
  function applyAt(dist, pitch, yaw, target) {
    camera.position.set(
      target.x + dist * Math.cos(pitch) * Math.sin(yaw),
      target.y + dist * Math.sin(pitch),
      target.z + dist * Math.cos(pitch) * Math.cos(yaw)
    );
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }
  function place() {
    const { yaw, pitch, dist, target } = view;
    applyAt(dist, pitch, yaw, target);
    if (opts.onView) opts.onView(view);
  }

  // 省域真实包围盒（世界坐标）：矩形地块里大片是海与邻省，拿矩形四角取景会把主体缩得很小
  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
  for (let i = 0; i < vIdx.length; i++) {
    if (vIdx[i] === 255) continue;
    const x = pos.getX(i), z = pos.getZ(i);
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
    if (z < bz0) bz0 = z; if (z > bz1) bz1 = z;
  }
  const CX = (bx0 + bx1) / 2, CZ = (bz0 + bz1) / 2;
  const HX = (bx1 - bx0) / 2, HZ = (bz1 - bz0) / 2;

  // 取样真实陆地顶点（每 5 个取 1），fit 用这些点而不是包围盒四角：
  // 浙江东北角是大片海，四角拟合会把陆地挤成中间一小团
  const LAND = [];
  for (let i = 0; i < vIdx.length; i += 5) {
    if (vIdx[i] === 255) continue;
    LAND.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
  }
  let CORNERS = LAND;
  const _v = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const FOV_HALF = Math.tan((camera.fov / 2) * Math.PI / 180);

  function ndcSpan(dist, pitch, target, list) {
    applyAt(dist, pitch, view.yaw, target);
    let x0 = 2, x1 = -2, y0 = 2, y1 = -2;
    for (const c of (list || CORNERS)) {
      _v.copy(c).project(camera);
      if (_v.x < x0) x0 = _v.x; if (_v.x > x1) x1 = _v.x;
      if (_v.y < y0) y0 = _v.y; if (_v.y > y1) y1 = _v.y;
    }
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hw: (x1 - x0) / 2, hh: (y1 - y0) / 2 };
  }

  // 取景：从远处往回收，每轮先对中再缩放。
  // 起点必须远（8），否则点跑到相机背后，投影值翻符号，迭代会发散——这是踩过的坑。
  function fit(pitch, at) {
    const target = at ? at.clone() : new THREE.Vector3(CX, 0, CZ);
    let dist = 8;
    for (let i = 0; i < 26; i += 1) {
      const s = ndcSpan(dist, pitch, target);
      applyAt(dist, pitch, view.yaw, target);
      _right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      _up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      const k = dist * FOV_HALF;
      target.addScaledVector(_right, s.cx * k * camera.aspect);
      target.addScaledVector(_up, s.cy * k);
      const span = Math.max(s.hw, s.hh);
      if (span > 1e-4) dist = Math.min(9, Math.max(0.25, dist * (span / 0.905)));
    }
    // 收敛后再对中一次，消掉缩放带来的偏移
    for (let i = 0; i < 6; i += 1) {
      const s = ndcSpan(dist, pitch, target);
      applyAt(dist, pitch, view.yaw, target);
      _right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      _up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      const k = dist * FOV_HALF;
      target.addScaledVector(_right, s.cx * k * camera.aspect);
      target.addScaledVector(_up, s.cy * k);
    }
    view.pitch = pitch;
    view.target.copy(target);
    view.dist = dist;
    view.homeTarget = target.clone();
    view.homeDist = dist;
    view.homePitch = pitch;
  }
  fit(view.pitch);
  place();

  // ---------- 交互：左键平移 / 右键或 Shift 旋转 / 滚轮朝光标缩放 ----------
  // 平移和旋转必须分开：只旋转的话，放大后永远只能看正中央，别处去不了。
  let drag = null;
  let soloLim = null;
  const pts = new Map();
  let pinch0 = 0, pinchDist0 = 0;
  const GROUND = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _gp = new THREE.Vector3();
  const dom = renderer.domElement;
  dom.style.touchAction = 'none';
  function clampTarget() {
    const m = soloLim ? 0 : 0.25;
    const lim = soloLim || { x0: bx0 - m, x1: bx1 + m, z0: bz0 - m, z1: bz1 + m };
    view.target.x = Math.max(lim.x0, Math.min(lim.x1, view.target.x));
    view.target.z = Math.max(lim.z0, Math.min(lim.z1, view.target.z));
    view.target.y = 0;
  }
  const zoomLimits = () => {
    const home = view.homeDist || 2.6;
    return [Math.min(0.45, home * 0.35), home * 1.05];
  };
  dom.addEventListener('contextmenu', (e) => e.preventDefault());
  dom.addEventListener('pointerdown', (e) => {
    dom.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      drag = { x: e.clientX, y: e.clientY, moved: 0, mode: (e.button === 2 || e.shiftKey) ? 'rot' : 'pan' };
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch0 = Math.hypot(a.x - b.x, a.y - b.y);
      pinchDist0 = view.dist;
      drag = null;
    }
  });
  dom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) { hoverAt(e.clientX, e.clientY); return; }
    const p = pts.get(e.pointerId);
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2) {
      // 双指：捏合缩放 + 移动旋转
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const [mn, mx] = zoomLimits();
      if (pinch0 > 0 && d > 20) view.dist = Math.max(mn, Math.min(mx, pinchDist0 * pinch0 / d));
      view.yaw -= dx * 0.0025;
      view.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, view.pitch + dy * 0.002));
      place();
      return;
    }
    if (!drag) return;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.mode === 'rot') {
      view.yaw -= dx * 0.005;
      view.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, view.pitch + dy * 0.004));
    } else {
      // 内容跟着手指走：target 向屏幕位移的反方向移动（投影到地面）
      const k = 2 * view.dist * FOV_HALF / Math.max(1, host.clientHeight);
      const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
      view.target.x += (-dx * cy - dy * sy) * k;
      view.target.z += (dx * sy - dy * cy) * k;
      clampTarget();
    }
    place();
  });
  function endPointer(e, allowPick) {
    pts.delete(e.pointerId);
    if (allowPick && drag && drag.moved < 5 && pts.size === 0) pick(e);
    if (pts.size === 1) {
      const [a] = [...pts.values()];
      drag = { x: a.x, y: a.y, moved: 99, mode: 'pan' };
    } else if (pts.size === 0) drag = null;
    try { dom.releasePointerCapture(e.pointerId); } catch (_) {}
  }
  dom.addEventListener('pointerup', (e) => endPointer(e, true));
  dom.addEventListener('pointercancel', (e) => endPointer(e, false));
  dom.addEventListener('pointerleave', () => setHover(null));
  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    // 缩放上下限都跟着本实例的取景距离走：省域和县页共用一套相对倍率，
    // 否则县页 homeDist 小、绝对上限 5 会让县缩成针尖大
    const [mn, mx] = zoomLimits();
    const nd = Math.max(mn, Math.min(mx, view.dist * (1 + Math.sign(e.deltaY) * 0.11)));
    if (nd === view.dist) return;
    // 朝光标缩放：光标下的地面点保持不动，target 沿该点方向按比例收放
    const r = dom.getBoundingClientRect();
    const p = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(p, camera);
    const hit = ray.ray.intersectPlane(GROUND, _gp);
    if (hit) {
      view.target.lerpVectors(hit, view.target, nd / view.dist);
      clampTarget();
    }
    view.dist = nd;
    place();
  }, { passive: false });

  // ---------- 拾取 ----------
  const ray = new THREE.Raycaster();
  function pickAt(clientX, clientY) {
    const r = dom.getBoundingClientRect();
    const p = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(p, camera);
    const hit = ray.intersectObject(mesh, false)[0];
    return hit ? adcodeAtPoint(hit.point) : null;
  }
  let hovRaf = 0;
  function hoverAt(cx, cy) {
    if (hovRaf) return;
    hovRaf = requestAnimationFrame(() => {
      hovRaf = 0;
      const ad = pickAt(cx, cy);
      setHover(ad);
      if (opts.onHover) opts.onHover(ad, cx, cy);
    });
  }
  function pick(e) {
    const ad = pickAt(e.clientX, e.clientY);
    if (ad && opts.onPick) opts.onPick(ad);
  }
  function adcodeAtPoint(pt) {
    const u = (pt.x + WX / 2) / WX;
    const v = (pt.z + WZ / 2) / WZ;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const px = Math.min(TC - 1, Math.floor(u * TC));
    const py = Math.min(TC - 1, Math.floor(v * TC));
    if (waterData && waterData[py * TC + px]) return null;
    const idx = ci[py * TC + px];
    if (idx === 255) return null;
    const row = ciJson[idx];
    return row ? row[0] : null;
  }

  // ---------- 聚焦 ----------
  function bboxOf(adcode) {
    let x0 = TC, x1 = -1, z0 = TC, z1 = -1;
    for (let py = 0; py < TC; py++) {
      for (let px = 0; px < TC; px++) {
        const idx = ci[py * TC + px];
        if (idx === 255) continue;
        const row = ciJson[idx];
        if (!row || row[0] !== adcode) continue;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < z0) z0 = py; if (py > z1) z1 = py;
      }
    }
    return x1 < 0 ? null : { x0, x1, z0, z1 };
  }
  // ---------- 县页模式 ----------
  // 省图和县图是两个独立实例：县页只需要一个县的地形，其余用 discarding 剪掉，
  // 相机贴近到这个县的包围盒刚好装满画面，省界描边只描这个县的界。
  let soloAd = null;
  let soloTarget = null;   // 县页取景中心；resetView / resize 都要用它，否则会飞回全省中心
  // 返回 -1 表示找不到（不能用 0，0 是上城区，会把"找不到"和第一个县混成一个）
  function countyIndexOf(adcode) {
    for (let i = 0; i < ciJson.length; i++) if (ciJson[i] && ciJson[i][0] === String(adcode)) return i;
    return -1;
  }
  function soloCounty(adcode) {
    const idx = countyIndexOf(adcode);
    if (idx < 0) return null;
    soloAd = String(adcode);
    if (curLayer === 'ndvi') setNdviYear(ndviYear, false);   // 进县页升 L2 瓦片
    hoverU.uSolo.value = idx + 1;
    hoverU.uMode.value = 1;
    const b = bboxOf(adcode);
    if (!b) return null;
    // 只拿这个县范围内的地形顶点来拟合，取景才不会被邻县的山撑开
    const pts = [];
    for (let i = 0; i < vIdx.length; i++) {
      if (vIdx[i] !== idx) continue;
      pts.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
    }
    CORNERS = pts.length ? pts : LAND;
    const cxT = ((b.x0 + b.x1) / 2 + 0.5) / TC, cyT = ((b.z0 + b.z1) / 2 + 0.5) / TC;
    soloTarget = new THREE.Vector3((cxT - 0.5) * WX, 0, (cyT - 0.5) * WZ);
    activeFocus = true;
    fit(view.pitch, soloTarget);
    place();
    soloLim = {
      x0: (b.x0 / TC - 0.5) * WX - 0.12, x1: ((b.x1 + 1) / TC - 0.5) * WX + 0.12,
      z0: (b.z0 / TC - 0.5) * WZ - 0.12, z1: ((b.z1 + 1) / TC - 0.5) * WZ + 0.12
    };
    surround.visible = false;
    detail = buildDetail(adcode);
    if (detail) { mat.map = detail.tex; mat.needsUpdate = true; }
    return { ad: String(adcode), bbox: b };
  }

  let activeFocus = false;
  function focusCounty(adcode) {
    const b = bboxOf(adcode);
    if (!b) return null;
    activeFocus = true;
    const cxT = ((b.x0 + b.x1) / 2 + 0.5) / TC, cyT = ((b.z0 + b.z1) / 2 + 0.5) / TC;
    const span = Math.max((b.x1 - b.x0) / TC * WX, (b.z1 - b.z0) / TC * WZ);
    // 只做「凑近看」，不做「贴脸」：贴太近会让纹理分辨率耗尽、地形糊成一片，
    // 也丢掉「全省还有多少没销」这个上下文
    const home = view.homeDist || view.dist;
    return {
      target: new THREE.Vector3((cxT - 0.5) * WX, 0, (cyT - 0.5) * WZ),
      dist: Math.max(home * 0.52, Math.min(home, span * 3.4))
    };
  }
  function flyTo(dest, ms = 620) {
    if (!dest) return;
    const s = { target: view.target.clone(), dist: view.dist, pitch: view.pitch,
      yaw: Math.atan2(Math.sin(view.yaw), Math.cos(view.yaw)) };
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      view.target.lerpVectors(s.target, dest.target, e);
      view.dist = s.dist + (dest.dist - s.dist) * e;
      view.pitch = s.pitch + ((view.homePitch || TOP_PITCH) - s.pitch) * e;
      view.yaw = s.yaw * (1 - e);
      place();
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  // ---------- 悬停：微浮起 + 白光线圈 + 其余压暗 ----------
  // 时序照檀溪：抬升 0.25s ease-out / 压暗 0.18s / 白边淡入 0.18s / 移出 0.15s
  let hoverZone = 0;
  const hv = { lift: 0, dim: 1, fade: 0 };
  const hvTo = { lift: 0, dim: 1, fade: 0 };
  const hvFrom = { lift: 0, dim: 1, fade: 0 };
  let hvT0 = 0, hvDur = 150, hvRun = false;
  const easeOut3 = (x) => 1 - Math.pow(1 - x, 3);
  function hvTick(now) {
    const k = hvDur <= 0 ? 1 : Math.min(1, (now - hvT0) / hvDur);
    const e = easeOut3(k);
    hv.lift = hvFrom.lift + (hvTo.lift - hvFrom.lift) * e;
    hv.dim = hvFrom.dim + (hvTo.dim - hvFrom.dim) * k;
    hv.fade = hvFrom.fade + (hvTo.fade - hvFrom.fade) * k;
    hoverU.uLift.value = hv.lift;
    hoverU.uDim.value = hv.dim;
    for (const m of hlMats) m.uniforms.uOpacity.value = hv.fade * m.userData.alpha;
    if (k < 1) requestAnimationFrame(hvTick); else hvRun = false;
  }
  function hvGo(to, dur) {
    hvFrom.lift = hv.lift; hvFrom.dim = hv.dim; hvFrom.fade = hv.fade;
    hvTo.lift = to.lift; hvTo.dim = to.dim; hvTo.fade = to.fade;
    hvDur = dur; hvT0 = performance.now();
    if (!hvRun) { hvRun = true; requestAnimationFrame(hvTick); }
  }
  function setHover(adcode) {
    if (soloAd) return;   // 县页只有一个县，悬停没有信息量
    // adcode -> 县索引；着色器里 uHover 存 idx+1，0 表示"没有县"，这样上城区（idx 0）也能高亮
    const key = adcode ? countyIndexOf(adcode) + 1 : 0;
    if (key === hoverZone) return;
    hoverZone = key;
    hoverU.uHover.value = key;
    hoverU.uHoverCity.value = key ? (cityKey[key - 1] || 0) : 0;
    hlUniforms.uHover.value = key;
    if (key === 0) hvGo({ lift: 0, dim: 1, fade: 0 }, 150);
    else hvGo({ lift: 1, dim: 0.72, fade: 1 }, 200);
    dom.style.cursor = key ? 'pointer' : 'grab';
  }

  let running = true;
  (function loop() {
    if (!running) return;
    renderer.render(scene, camera);
    requestAnimationFrame(loop);
  })();

  const ro = new ResizeObserver(() => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    hlUniforms.uResolution.value.set(w, h);
    if (soloAd) { fit(view.homePitch || TOP_PITCH, soloTarget || undefined); place(); }
    else if (!activeFocus) { fit(view.pitch); view.homeTarget = view.target.clone(); view.homeDist = view.dist; view.homePitch = view.pitch; place(); }
  });
  ro.observe(host);

  function resetView() {
    // 摆正 = 指北针朝上：yaw 归零后再取景，俯仰回到进场俯角
    view.yaw = 0;
    if (soloAd) { fit(view.homePitch || TOP_PITCH, soloTarget || undefined); place(); return; }
    flyTo({ target: (view.homeTarget || new THREE.Vector3(0, 0, 0)).clone(), dist: view.homeDist || 3.05 });
  }

  // 县页只要「一个县、一个颜色」，其余全部不着色
  function paintOne(ad, col) {
    // only：界外像素写目标县同色 + alpha=0，形状完全交给纹理 alpha。
    // 不再做「向外复制 2 圈 alpha=255」的膨胀 —— 那会把轮廓硬生生胀出 2px 硬边，
    // 抗锯齿反而没了；染色已保证界外也是同一种颜色，双线性只融透明度。
    const at = (a) => (a === String(ad) ? { col, emphasis: 1 } : { col: NONE, emphasis: 0 });
    const opts = { skipBorder: true, only: String(ad) };
    lastCountyAt = at; lastOpts = opts;
    if (detail && detail.ad === String(ad)) paintDetail(at, opts);
    else paint(at, opts);
  }
  // 切图层：立刻重绘一次（ndvi 图还没到时先用灰底，解码完再重绘）
  async function setLayer(name) {
    curLayer = name || 'count';
    if (curLayer === 'ndvi') {
      repaintCurrent();
      await setNdviYear(ndviYear, true);   // 先 L0 立刻有图
      setNdviYear(ndviYear, false);        // 再后台升 L1/L2
    }
    if (curLayer === 'landuse') {
      repaintCurrent();
      await loadLanduse();
    }
    repaintCurrent();
    return curLayer;
  }
  function resetSolo() {
    hoverU.uSolo.value = 0; hoverU.uMode.value = 0; hoverU.uHover.value = 0;
    soloAd = null; soloTarget = null; soloLim = null; activeFocus = false;
    if (curLayer === 'ndvi') setNdviYear(ndviYear, false);   // 回省图降回 L1
    CORNERS = LAND;
    detail = null;
    mat.map = tex;
    mat.needsUpdate = true;
    surround.visible = true;
  }

  return { paint, paintOne, setLayer, setNdviYear, preloadNdviLo, soloCounty, resetSolo, focusCounty, flyTo, resetView, adcodeAtPoint, setHover, view, SEA, OUT, NONE,
    ndviInfo: () => ({ year: ndviYear, lod: ndviLod, res: ndviData && ndviData.res }),
    snapshot: () => renderer.domElement.toDataURL('image/png'),
    _dbg: { pickAt, camera, mesh, ray, hoverU, mat, renderer, scene, ci, ciJson, WX, WZ, TC, three: THREE, vIdx, N, place, bboxOf, surfAt, hyOf, hlGeo },
    dispose() { running = false; ro.disconnect(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); } };
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
}