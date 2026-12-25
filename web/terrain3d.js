/* 销号 · 浙江三维地形 —— 本地 DEM + three.js（按需导入 Tree-shaking + 脏标记按需渲染）
   渲染策略：几何体只做高度，光照全部烘焙进纹理（hillshade × 县色），
   材质用无光照的 MeshBasicMaterial，保证县界锐利、明暗有立体感。 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { DATA_VER } from './assets-ver.js';

// 两个界面各要一份地形（省图 / 县图），共享基础数据，避免重复下载与预计算
const CACHE = new Map();
const cached = (key, fn) => {
  if (!CACHE.has(key)) CACHE.set(key, fn());
  return CACHE.get(key);
};

// 并发受限的异步池，避免移动端同时解码大量 L2 瓦片导致 OOM
async function runPool(items, limit, worker) {
  let idx = 0;
  const n = Math.min(limit, items.length);
  const tasks = Array.from({ length: n }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await worker(cur);
    }
  });
  await Promise.all(tasks);
}

export async function createTerrain(host, opts = {}) {
  const LON0 = 118.0, LON1 = 123.0, LAT0 = 27.0, LAT1 = 31.25;
  const KX = Math.cos(((LAT0 + LAT1) / 2) * Math.PI / 180);
  const WX = 2.0;
  const WZ = WX * ((LAT1 - LAT0) / ((LON1 - LON0) * KX));
  const MAX_ELEV = 2200;
  const EXAG = 0.000065;      // 世界单位/米

  const NB = 384;             // 源高度场分辨率（heights-384.bin）
  const N = 768;              // 几何分辨率
  const TC = 3072;            // 纹理 / 县索引 / 土地利用分辨率（1:1 对齐）
  const NC = 6144;            // NDVI L2 瓦片逻辑全图分辨率

  // ---------- 高度场（跨实例共享，只算一次） ----------
  const elev = await cached('elev768', async () => {
    const buf = await fetch('data/heights-384.bin').then((r) => r.arrayBuffer());
    const H16 = new Uint16Array(buf);
    const raw0 = new Float32Array(NB * NB);
    for (let i = 0; i < NB * NB; i++) raw0[i] = (H16[i] / 65535) * MAX_ELEV;
    const raw = new Float32Array(N * N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const gx = Math.min(NB - 1.001, Math.max(0, (x + 0.5) / N * NB - 0.5));
        const gy = Math.min(NB - 1.001, Math.max(0, (y + 0.5) / N * NB - 0.5));
        const x0 = Math.floor(gx), y0 = Math.floor(gy);
        const fx = gx - x0, fy = gy - y0;
        const x1 = Math.min(NB - 1, x0 + 1), y1 = Math.min(NB - 1, y0 + 1);
        raw[y * N + x] =
          raw0[y0 * NB + x0] * (1 - fx) * (1 - fy) + raw0[y0 * NB + x1] * fx * (1 - fy) +
          raw0[y1 * NB + x0] * (1 - fx) * fy + raw0[y1 * NB + x1] * fx * fy;
      }
    }
    const out = new Float32Array(N * N);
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
        out[y * N + x] = s / c;
      }
    }
    return out;
  });

  // ---------- 县区索引底图 ----------
  const [ciJson, ci] = await Promise.all([
    cached('ciJson', () => fetch('data/county-index.json').then((r) => r.json())),
    cached('ci3072', () => loadImage('data/county-index.webp?v=' + DATA_VER.countyIdx).then((idxImg) => {
      const cvs = document.createElement('canvas');
      cvs.width = cvs.height = TC;
      const cx = cvs.getContext('2d', { willReadFrequently: true });
      cx.imageSmoothingEnabled = false;
      cx.drawImage(idxImg, 0, 0, TC, TC);
      const src = cx.getImageData(0, 0, TC, TC).data;
      const a = new Uint8Array(TC * TC);
      for (let i = 0; i < TC * TC; i++) a[i] = src[i * 4];
      return a;
    })),
  ]);

  function elevAt(px, py) {
    const gx = Math.min(N - 1.001, Math.max(0, (px + 0.5) / TC * N - 0.5));
    const gy = Math.min(N - 1.001, Math.max(0, (py + 0.5) / TC * N - 0.5));
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1);
    return (
      elev[y0 * N + x0] * (1 - fx) * (1 - fy) + elev[y0 * N + x1] * fx * (1 - fy) +
      elev[y1 * N + x0] * (1 - fx) * fy + elev[y1 * N + x1] * fx * fy
    );
  }
  const metersPerPx = (LON1 - LON0) * 111320 * KX / TC;
  const LX = -0.62, LZ = -0.78;
  const LEN = Math.hypot(LX, LZ);
  const lx = LX / LEN, lz = LZ / LEN;
  const lightDenom = Math.hypot(lx, 0.55, lz);
  const shadeOf = (dzdx, dzdy) => {
    const nl = Math.hypot(dzdx, 1, dzdy);
    const dot = (-dzdx * lx + 0.55 - dzdy * lz) / (nl * lightDenom);
    return 0.58 + 0.60 * Math.max(0, Math.min(1, dot * 0.62 + 0.5));
  };

  // ---------- 烘焙预计算（省图/县图共享一次） ----------
  const PREP = await cached('prep1536', () => {
    const PR = 1536, P2 = PR * PR, S = TC / PR;
    const E0 = new Float32Array(P2);
    const SH22 = new Float32Array(P2);
    const SH11 = new Float32Array(P2);
    const GRAD = new Float32Array(P2);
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

  // 网格顶点属性（跨省图/县图共享计算）
  const { vIdx, edgeAttr, hOut } = await cached('meshMeta', () => {
    const vIdx0 = new Uint8Array(N * N);
    for (let gy = 0; gy < N; gy++) {
      for (let gx = 0; gx < N; gx++) {
        const px = Math.min(TC - 1, Math.floor((gx + 0.5) / N * TC));
        const py = Math.min(TC - 1, Math.floor((gy + 0.5) / N * TC));
        vIdx0[gy * N + gx] = ci[py * TC + px];
      }
    }
    const edgeDist = new Float32Array(N * N);
    edgeDist.fill(9);
    for (let gy = 0; gy < N; gy++) {
      for (let gx = 0; gx < N; gx++) {
        const i = gy * N + gx, c0 = vIdx0[i];
        let isEdge = false;
        for (let dy = -1; dy <= 1 && !isEdge; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = gy + dy, xx = gx + dx;
            if (yy < 0 || yy >= N || xx < 0 || xx >= N || vIdx0[yy * N + xx] !== c0) {
              isEdge = true;
              break;
            }
          }
        }
        if (isEdge) edgeDist[i] = 0;
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      const next = Float32Array.from(edgeDist);
      for (let gy = 1; gy < N - 1; gy++) {
        for (let gx = 1; gx < N - 1; gx++) {
          const i = gy * N + gx;
          if (edgeDist[i] === 0) continue;
          let mn = edgeDist[i];
          if (edgeDist[i - N] < mn) mn = edgeDist[i - N];
          if (edgeDist[i + N] < mn) mn = edgeDist[i + N];
          if (edgeDist[i - 1] < mn) mn = edgeDist[i - 1];
          if (edgeDist[i + 1] < mn) mn = edgeDist[i + 1];
          next[i] = mn + 1;
        }
      }
      edgeDist.set(next);
    }
    const edgeAttr0 = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) edgeAttr0[i] = Math.min(1, edgeDist[i] / 2.5);

    const hOut0 = Float32Array.from(elev);
    for (let pass = 0; pass < 8; pass++) {
      const prev = Float32Array.from(hOut0);
      let touched = 0;
      for (let gy = 1; gy < N - 1; gy++) {
        for (let gx = 1; gx < N - 1; gx++) {
          const i = gy * N + gx;
          if (vIdx0[i] !== 255) continue;
          let s = 0, c = 0;
          for (const j of [i - N, i + N, i - 1, i + 1]) {
            if (vIdx0[j] === 255 && prev[j] === elev[j]) continue;
            s += prev[j]; c++;
          }
          if (!c) continue;
          hOut0[i] = s / c; touched++;
        }
      }
      if (!touched) break;
    }
    return { vIdx: vIdx0, edgeAttr: edgeAttr0, hOut: hOut0 };
  });

  // ---------- 场景 & 按需渲染调度 ----------
  const scene = new Scene();
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  let curW = Math.max(1, host.clientWidth);
  let curH = Math.max(1, host.clientHeight);
  renderer.setSize(curW, curH);
  renderer.domElement.className = 'gl';
  host.appendChild(renderer.domElement);

  const camera = new PerspectiveCamera(34, curW / curH, 0.01, 60);

  let running = true;
  let ctxLost = false;
  let inView = true;
  let dirty = true;
  let rafId = 0;

  function renderNow() {
    rafId = 0;
    if (!running || ctxLost || !inView || document.hidden) {
      dirty = true;
      return;
    }
    dirty = false;
    renderer.render(scene, camera);
  }
  function requestRender() {
    dirty = true;
    if (!running || ctxLost || !inView || document.hidden || rafId) return;
    rafId = requestAnimationFrame(renderNow);
  }

  const onVisChange = () => {
    if (!document.hidden && dirty) requestRender();
  };
  document.addEventListener('visibilitychange', onVisChange);

  let io = null;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver((entries) => {
      inView = entries.some((e) => e.isIntersecting);
      if (inView && dirty) requestRender();
    }, { threshold: 0.01 });
    io.observe(host);
  }

  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    ctxLost = true;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (running) host.classList.add('ctxlost');
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    ctxLost = false;
    host.classList.remove('ctxlost');
    repaintCurrent();
    requestRender();
  });

  const geo = new PlaneGeometry(WX, WZ, N - 1, N - 1);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < N * N; i++) pos.setY(i, hOut[i] * EXAG);
  pos.needsUpdate = true;

  const countyAttr = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) countyAttr[i] = vIdx[i];
  geo.setAttribute('aCounty', new BufferAttribute(countyAttr, 1));
  geo.setAttribute('aEdge', new BufferAttribute(edgeAttr, 1));

  const cityKey = ciJson.map((r) => (r ? parseFloat(String(r[0]).slice(0, 4)) : 0));
  const cityAttr = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) cityAttr[i] = vIdx[i] === 255 ? 0 : cityKey[vIdx[i]];
  geo.setAttribute('aCity', new BufferAttribute(cityAttr, 1));

  const texData = new Uint8Array(TC * TC * 4);
  const tex = new DataTexture(texData, TC, TC, RGBAFormat);
  tex.flipY = true;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;

  const hoverU = {
    uHover: { value: 0 },
    uHoverCity: { value: 0 },
    uLift: { value: 0 },
    uDim: { value: 1 },
    uSolo: { value: 0 },
    uMode: { value: 0 },
  };
  const mat = new MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.5 });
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
      shader.vertexShader,
    ].join('\n').replace('#include <begin_vertex>', [
      '#include <begin_vertex>',
      'vCounty = aCounty;',
      'vCity = aCity;',
    ].join('\n'));
    shader.fragmentShader = [
      'uniform float uHover;',
      'uniform float uHoverCity;',
      'uniform float uDim;',
      'uniform float uSolo;',
      'uniform float uMode;',
      'varying float vCounty;',
      'varying float vCity;',
      shader.fragmentShader,
    ].join('\n').replace('#include <dithering_fragment>', [
      '#include <dithering_fragment>',
      'if (uSolo > 0.5 && gl_FragColor.a < 0.02) discard;',
      'float hc = uHover - 1.0;',
      'float hov = step(0.5, uHover) * (1.0 - step(0.5, uMode));',
      'float mine = step(0.5, 1.0 - abs(vCounty - hc));',
      'float sameCity = step(0.5, 1.0 - abs(vCity - uHoverCity));',
      'float grayAmt = mix(0.90, 0.45, sameCity);',
      'float dim = mix(0.60, 0.92, sameCity);',
      'float lum = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));',
      'vec3 grayed = mix(gl_FragColor.rgb, vec3(lum), grayAmt) * dim;',
      'gl_FragColor.rgb = mix(gl_FragColor.rgb, grayed, hov * (1.0 - mine));',
      'gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 1.10 + vec3(0.02, 0.017, 0.012), hov * mine);',
    ].join('\n'));
  };
  const mesh = new Mesh(geo, mat);
  scene.add(mesh);

  const surround = new Group();
  scene.add(surround);

  // ---------- 配色与多图层 ----------
  const SEA = [223, 231, 236];
  const OUT = [243, 241, 234];
  const NONE = [201, 203, 197];
  const PAPER = [247, 245, 240];

  let curLayer = 'count';
  let ndviData = null;   // {res, ox, oy, w, h, data}
  let ndviYear = 2026;
  let ndviLod = -1;
  let ndviTok = 0;
  let lastCountyAt = () => NONE;
  let lastOpts = null;

  const ndviLoMem = new Map();
  const ndviMidMem = new Map();
  const ndviTileMem = new Map();

  function ndviDecode(im, res) {
    const c = document.createElement('canvas');
    c.width = c.height = res;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0, res, res);
    return { res, ox: 0, oy: 0, w: res, h: res, data: g.getImageData(0, 0, res, res).data };
  }
  const ndviLoadLo = (y) => {
    if (ndviLoMem.has(y)) return Promise.resolve(ndviLoMem.get(y));
    return loadImage('data/layer-ndvi-' + y + '-lo.webp?v=' + DATA_VER.ndvi)
      .then((im) => { const d = ndviDecode(im, 512); ndviLoMem.set(y, d); return d; });
  };
  const preloadNdviLo = (years) => Promise.all((years || []).map((y) => ndviLoadLo(y).catch(() => null)));
  const ndviLoadMid = (y) => {
    if (ndviMidMem.has(y)) return Promise.resolve(ndviMidMem.get(y));
    return loadImage('data/layer-ndvi-' + y + '-mid.webp?v=' + DATA_VER.ndvi)
      .then((im) => {
        const d = ndviDecode(im, Math.min(1536, im.naturalWidth || 1536));
        ndviMidMem.set(y, d);
        if (ndviMidMem.size > 2) ndviMidMem.delete(ndviMidMem.keys().next().value);
        return d;
      });
  };

  // L2 瓦片：仅分配与当前县 bbox 相交的局部画布（内存从 ~151MB 降至 ~4-16MB），并发上限 4，单县 LRU
  async function ndviLoadTiles(y, b) {
    if (!b) return null;
    const man = await cached('ndviMan:' + y, () =>
      fetch('data/ndvi-tiles-' + y + '.json?v=' + DATA_VER.ndviTiles)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null));
    if (!man || !man.grid) return null;
    const G = man.grid, cell = NC / G;
    const x0 = Math.max(0, Math.floor(b.x0 / TC * G));
    const x1 = Math.min(G - 1, Math.floor(b.x1 / TC * G));
    const y0 = Math.max(0, Math.floor(b.z0 / TC * G));
    const y1 = Math.min(G - 1, Math.floor(b.z1 / TC * G));
    const key = y + ':' + x0 + ',' + y0 + ',' + x1 + ',' + y1;
    if (ndviTileMem.has(key)) return ndviTileMem.get(key);

    const w = (x1 - x0 + 1) * cell;
    const h = (y1 - y0 + 1) * cell;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    const jobs = [];
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) jobs.push([tx, ty]);
    }
    await runPool(jobs, 4, async ([tx, ty]) => {
      try {
        const im = await loadImage('data/tiles/ndvi-' + y + '/' + tx + '-' + ty + '.webp?v=' + DATA_VER.ndvi);
        g.drawImage(im, (tx - x0) * cell, (ty - y0) * cell, cell, cell);
      } catch (_) {}
    });
    const resObj = {
      res: NC,
      ox: x0 * cell,
      oy: y0 * cell,
      w,
      h,
      data: g.getImageData(0, 0, w, h).data,
    };
    ndviTileMem.set(key, resObj);
    if (ndviTileMem.size > 2) ndviTileMem.delete(ndviTileMem.keys().next().value);
    return resObj;
  }

  const NDVI_S = [0, 0, 0];
  function ndviAt(gx, gy) {
    const d = ndviData;
    const arr = d.data;
    const R = d.res, S = R / TC;
    const lx = gx * S - 0.5 - d.ox;
    const ly = gy * S - 0.5 - d.oy;
    if (lx < 0 || ly < 0 || lx > d.w - 1 || ly > d.h - 1) {
      NDVI_S[0] = 214; NDVI_S[1] = 214; NDVI_S[2] = 206;
      return NDVI_S;
    }
    const x0 = Math.floor(lx), y0 = Math.floor(ly);
    const fx = lx - x0, fy = ly - y0;
    const x1 = Math.min(d.w - 1, x0 + 1), y1 = Math.min(d.h - 1, y0 + 1);
    const k00 = (y0 * d.w + x0) * 4, k10 = (y0 * d.w + x1) * 4;
    const k01 = (y1 * d.w + x0) * 4, k11 = (y1 * d.w + x1) * 4;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy, w11 = fx * fy;
    const a = arr[k00 + 3] * w00 + arr[k10 + 3] * w10 + arr[k01 + 3] * w01 + arr[k11 + 3] * w11;
    if (a <= 8) { NDVI_S[0] = 214; NDVI_S[1] = 214; NDVI_S[2] = 206; return NDVI_S; }
    for (let c = 0; c < 3; c++) {
      NDVI_S[c] = arr[k00 + c] * w00 + arr[k10 + c] * w10 + arr[k01 + c] * w01 + arr[k11 + c] * w11;
    }
    return NDVI_S;
  }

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
    if (tok !== ndviTok || !d) return;
    ndviData = d;
    ndviLod = want;
    if (curLayer === 'ndvi') repaintCurrent();
  }

  // 土地利用（ESA WorldCover 2021）：解码为 3072²（9MB，与县索引 1:1，替代原 6144² 的 36MB）
  const LU_PAL = [
    [58, 110, 64], [168, 196, 120], [222, 201, 126], [188, 110, 102],
    [214, 205, 188], [169, 198, 216], [126, 178, 168], [220, 214, 200],
  ];
  let luClass = null;
  function loadLanduse() {
    if (luClass) return Promise.resolve(luClass);
    return cached('lu3072', () =>
      loadImage('data/layer-landuse.webp?v=' + DATA_VER.landuse).then((im) => {
        const c = document.createElement('canvas');
        c.width = c.height = TC;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.imageSmoothingEnabled = false;
        g.drawImage(im, 0, 0, TC, TC);
        const d = g.getImageData(0, 0, TC, TC).data;
        const cls = new Uint8Array(TC * TC);
        const pal = new Map(LU_PAL.map((p, i) => [(p[0] << 16) | (p[1] << 8) | p[2], i]));
        for (let i = 0; i < cls.length; i++) {
          const k = i * 4;
          cls[i] = d[k + 3] <= 8 ? 255 : (pal.get((d[k] << 16) | (d[k + 1] << 8) | d[k + 2]) ?? 7);
        }
        return cls;
      }).catch(() => null)
    ).then((cls) => { luClass = cls; return cls; });
  }
  const LU_S = [0, 0, 0];
  function luAt(gx, gy) {
    const nx = Math.min(TC - 1, Math.max(0, Math.floor(gx)));
    const ny = Math.min(TC - 1, Math.max(0, Math.floor(gy)));
    const c = luClass[ny * TC + nx];
    if (c === 255) { LU_S[0] = 214; LU_S[1] = 214; LU_S[2] = 206; }
    else { const p = LU_PAL[c]; LU_S[0] = p[0]; LU_S[1] = p[1]; LU_S[2] = p[2]; }
    return LU_S;
  }

  // 水体掩码（共享缓存 + 空闲加载）
  const WATER_RGB = [169, 198, 216];
  let waterData = null;
  function loadWater() {
    return cached('water3072', () =>
      loadImage('data/water-mask.webp?v=' + DATA_VER.water).then((im) => {
        const c = document.createElement('canvas');
        c.width = c.height = TC;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.imageSmoothingEnabled = false;
        g.drawImage(im, 0, 0, TC, TC);
        const d = g.getImageData(0, 0, TC, TC).data;
        const w = new Uint8Array(TC * TC);
        for (let i = 0; i < w.length; i++) w[i] = d[i * 4] > 127 ? 1 : 0;
        return w;
      }).catch(() => null)
    ).then((w) => { waterData = w; return w; });
  }
  const loadWaterIdle = () => loadWater().then((w) => { if (w && running) repaintCurrent(); });
  if (window.requestIdleCallback) window.requestIdleCallback(loadWaterIdle);
  else setTimeout(loadWaterIdle, 350);

  const ELEV_STOPS = [
    [0, [240, 244, 232]], [60, [226, 236, 205]], [180, [201, 220, 172]],
    [350, [216, 214, 156]], [600, [217, 190, 124]], [900, [201, 152, 94]],
    [1300, [176, 116, 74]], [1750, [146, 86, 60]], [2200, [110, 58, 45]],
  ];
  function elevColor(e) {
    for (let i = 1; i < ELEV_STOPS.length; i++) {
      if (e <= ELEV_STOPS[i][0]) {
        const a = ELEV_STOPS[i - 1], b = ELEV_STOPS[i];
        const t = (e - a[0]) / (b[0] - a[0]);
        return [
          a[1][0] + (b[1][0] - a[1][0]) * t,
          a[1][1] + (b[1][1] - a[1][1]) * t,
          a[1][2] + (b[1][2] - a[1][2]) * t,
        ];
      }
    }
    return ELEV_STOPS[ELEV_STOPS.length - 1][1];
  }

  function paint(countyAt, optsArg) {
    const o = optsArg || {};
    if (countyAt) lastCountyAt = countyAt;
    if (optsArg) lastOpts = optsArg;
    const layer = o.layer || curLayer;
    const skipBorder = !!o.skipBorder;
    const only = o.only || null;
    const onlyCol = only ? countyAt(String(only)) : null;
    const ring = onlyCol ? (Array.isArray(onlyCol) ? onlyCol : onlyCol.col) : null;
    const cbuf = new Map();
    const CIV = 100, CIV_INDEX = 500;
    const PS = TC / PREP.res;
    for (let py = 0; py < TC; py++) {
      const prow = ((py / PS) | 0) * PREP.res;
      for (let px = 0; px < TC; px++) {
        const i = py * TC + px;
        const pi = prow + ((px / PS) | 0);
        const k = i * 4;
        const idx = ci[i];
        if (idx === 255) {
          texData[k] = 0; texData[k + 1] = 0; texData[k + 2] = 0; texData[k + 3] = 0;
          continue;
        }
        const row = ciJson[idx];
        const ad = row ? row[0] : null;
        const isTarget = !only || ad === only;
        let col, shade = 1, alpha = 255, emphasize = 0;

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
          col = [
            col[0] * 0.75 + PAPER[0] * 0.25,
            col[1] * 0.75 + PAPER[1] * 0.25,
            col[2] * 0.75 + PAPER[2] * 0.25,
          ];
        } else {
          if (!cbuf.has(ad)) {
            const v = countyAt(ad);
            cbuf.set(ad, Array.isArray(v) ? { col: v, emphasis: 0 } : (v || { col: NONE, emphasis: 0 }));
          }
          const spec = cbuf.get(ad);
          col = spec.col;
          emphasize = spec.emphasis;
        }

        if (!isTarget) {
          alpha = 0;
          if (ring) col = ring;
        }
        if (!isW && layer !== 'landuse') shade = layer === 'elev' ? PREP.SH11[pi] : PREP.SH22[pi];

        if (layer === 'elev') {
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
        if (!skipBorder && !isW && PREP.BORDER[i]) {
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
    requestRender();
  }

  // ---------- 县页细节纹理（按设备自适应 1536/2048 + 显式释放显存） ----------
  const DT = ((window.devicePixelRatio || 1) >= 2 && (!navigator.deviceMemory || navigator.deviceMemory >= 4)) ? 2048 : 1536;
  let detail = null;
  function disposeDetail() {
    if (!detail) return;
    detail.tex.dispose();
    detail = null;
  }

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
    const t = new DataTexture(data, DT, DT, RGBAFormat);
    t.flipY = true;
    t.magFilter = LinearFilter;
    t.minFilter = LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = SRGBColorSpace;
    t.repeat.set(1 / su, 1 / sv);
    t.offset.set(-X0 / TC / su, -(1 - Y1 / TC) / sv);
    t.needsUpdate = true;
    return { ad: String(ad), data, tex: t, E0, SH22, SH11, GRAD, BORDER, CI, X0, X1, Y0, Y1, mpp };
  }

  function paintDetail(countyAt, optsArg) {
    const D = detail;
    if (!D) return paint(countyAt, optsArg);
    const o = optsArg || {};
    if (countyAt) lastCountyAt = countyAt;
    if (optsArg) lastOpts = optsArg;
    const layer = o.layer || curLayer;
    const only = D.ad;
    const onlyCol = countyAt ? countyAt(only) : null;
    const ring = onlyCol ? (Array.isArray(onlyCol) ? onlyCol : onlyCol.col) : null;
    const cbuf = new Map();
    const CIV = 100, CIV_INDEX = 500;
    const gradMin = 6.3e-5 * D.mpp;
    const { data, E0, SH22, SH11, GRAD, BORDER, CI, X0, X1, Y0, Y1 } = D;
    for (let py = 0; py < DT; py++) {
      const gy = Y0 + (py + 0.5) / DT * (Y1 - Y0);
      for (let px = 0; px < DT; px++) {
        const i = py * DT + px, k = i * 4;
        const idx = CI[i];
        if (idx === 255) { data[k + 3] = 0; continue; }
        const row = ciJson[idx];
        const ad = row ? row[0] : null;
        let col, shade = 1, alpha = 255;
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
          col = [
            col[0] * 0.75 + PAPER[0] * 0.25,
            col[1] * 0.75 + PAPER[1] * 0.25,
            col[2] * 0.75 + PAPER[2] * 0.25,
          ];
        } else {
          if (!cbuf.has(ad)) {
            const v = countyAt(ad);
            cbuf.set(ad, Array.isArray(v) ? { col: v, emphasis: 0 } : (v || { col: NONE, emphasis: 0 }));
          }
          col = cbuf.get(ad).col;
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
    requestRender();
  }

  const repaintCurrent = () => {
    const o = Object.assign({}, lastOpts, { layer: curLayer });
    if (detail && soloAd && detail.ad === soloAd) paintDetail(lastCountyAt, o);
    else paint(lastCountyAt, o);
  };

  // ---------- 悬停白边：县界线段，屏幕空间加宽 ----------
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
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  mv.z += 0.020;',
    '  vec4 clip = projectionMatrix * mv;',
    '  vec3 q = position + aDir * aLen;',
    '  vec4 mv2 = modelViewMatrix * vec4(q, 1.0);',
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
    '}',
  ].join('\n');
  const HL_FRAG = [
    'uniform vec3 uColor;',
    'uniform float uOpacity;',
    'varying float vKeep;',
    'void main() {',
    '  if (vKeep < 0.5 || uOpacity <= 0.001) discard;',
    '  gl_FragColor = vec4(uColor, uOpacity);',
    '}',
  ].join('\n');

  function surfAt(px, py) {
    const gx = Math.min(N - 1.0001, Math.max(0, (px + 0.5) / TC * N - 0.5));
    const gy = Math.min(N - 1.0001, Math.max(0, (py + 0.5) / TC * N - 0.5));
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1);
    const ha = elev[y0 * N + x0], hb = elev[y1 * N + x0];
    const hc = elev[y1 * N + x1], hd = elev[y0 * N + x1];
    return (fx + fy <= 1)
      ? ha + (hd - ha) * fx + (hb - ha) * fy
      : hc + (hb - hc) * (1 - fx) + (hd - hc) * (1 - fy);
  }
  const wxOf = (px) => (px / TC) * WX - WX / 2;
  const wzOf = (py) => (py / TC) * WZ - WZ / 2;
  const hyOf = (px, py) => surfAt(px, py) * EXAG + 0.0022;

  // ---------- 周边平面（改用无损 surround.webp，空闲加载） ----------
  const loadSurroundIdle = () => {
    cached('surround', () => Promise.all([
      loadImage('data/surround.webp?v=' + DATA_VER.surround),
      fetch('data/surround-lines.json?v=3').then((r) => r.json()),
    ])).then(([im, sj]) => {
      if (!running) return;
      const [ex0, ex1, ey0, ey1] = sj.meta.ext;
      const SX = (lon) => (lon - 120.5) * (WX / 5);
      const SZ = (lat) => (29.125 - lat) * (WZ / 4.25);
      const pg = new PlaneGeometry((ex1 - ex0) * WX / 5, (ey1 - ey0) * WZ / 4.25);
      pg.rotateX(-Math.PI / 2);
      const st = new Texture(im);
      st.flipY = true;
      st.colorSpace = SRGBColorSpace;
      st.anisotropy = renderer.capabilities.getMaxAnisotropy();
      st.needsUpdate = true;
      const plane = new Mesh(pg, new MeshBasicMaterial({ map: st }));
      plane.position.set(SX((ex0 + ex1) / 2), -0.004, SZ((ey0 + ey1) / 2));
      plane.renderOrder = -1;
      surround.add(plane);

      const drapeY = (lon, lat) => {
        const px = (lon - 118) / 5 * (TC - 1), py = (31.25 - lat) / 4.25 * (TC - 1);
        if (px >= 0 && px < TC && py >= 0 && py < TC && ci[Math.floor(py) * TC + Math.floor(px)] !== 255) {
          return surfAt(px, py) * EXAG + 0.0028;
        }
        return -0.002;
      };
      const borderMat = new LineDashedMaterial({ color: 0x2a241c, dashSize: 0.028, gapSize: 0.018, transparent: true, opacity: 0.85 });
      for (const ring of sj.borders) {
        const pts = ring.map(([lon, lat]) => new Vector3(SX(lon), drapeY(lon, lat), SZ(lat)));
        const ln = new Line(new BufferGeometry().setFromPoints(pts), borderMat);
        ln.computeLineDistances();
        surround.add(ln);
      }
      const riverMat = new LineBasicMaterial({ color: 0x2c6fa8, transparent: true, opacity: 0.85 });
      for (const r of sj.rivers) {
        const pts = r.pts.map(([lon, lat]) => new Vector3(SX(lon), drapeY(lon, lat) + 0.0006, SZ(lat)));
        surround.add(new Line(new BufferGeometry().setFromPoints(pts), riverMat));
      }
      requestRender();
    }).catch(() => {});
  };
  if (window.requestIdleCallback) window.requestIdleCallback(loadSurroundIdle);
  else setTimeout(loadSurroundIdle, 180);

  // ---------- 县界描边几何 ----------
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
            pushSeg(wxOf(ax), wzOf(ay), hyOf(ax, ay), wxOf(bx), wzOf(by), hyOf(bx, by), idx);
          }
        }
      }
    }
  }
  const hlGeo = new BufferGeometry();
  hlGeo.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
  hlGeo.setAttribute('aSide', new BufferAttribute(new Float32Array(0), 1));
  hlGeo.setAttribute('aEnd', new BufferAttribute(new Float32Array(0), 1));
  hlGeo.setAttribute('aLen', new BufferAttribute(new Float32Array(0), 1));
  hlGeo.setAttribute('aDir', new BufferAttribute(new Float32Array(0), 3));
  hlGeo.setAttribute('aCounty', new BufferAttribute(new Float32Array(0), 1));
  const applyEdges = () => {
    hlGeo.setAttribute('position', new BufferAttribute(Float32Array.from(hlPos), 3));
    hlGeo.setAttribute('aSide', new BufferAttribute(Float32Array.from(hlSide), 1));
    hlGeo.setAttribute('aEnd', new BufferAttribute(Float32Array.from(hlEnd), 1));
    hlGeo.setAttribute('aLen', new BufferAttribute(Float32Array.from(hlLen), 1));
    hlGeo.setAttribute('aDir', new BufferAttribute(Float32Array.from(hlDir), 3));
    hlGeo.setAttribute('aCounty', new BufferAttribute(Float32Array.from(hlZone), 1));
    hlGeo.setIndex(hlIndex);
    hlGeo.computeBoundingSphere();
    requestRender();
  };
  cached('geojson', () => fetch('data/county.min.geojson').then((r) => r.json()))
    .then((gj) => { if (running) { buildEdgesFromGeo(gj); applyEdges(); } })
    .catch(() => {});

  const hlUniforms = {
    uHover: hoverU.uHover,
    uResolution: { value: new Vector2(curW, curH) },
    uColor: { value: new Color('#ffffff') },
  };
  const hlMats = [];
  function hlPass(px, alpha, hexColor) {
    const m = new ShaderMaterial({
      vertexShader: HL_VERT,
      fragmentShader: HL_FRAG,
      uniforms: {
        uHover: hlUniforms.uHover,
        uResolution: hlUniforms.uResolution,
        uColor: { value: new Color(hexColor || '#ffffff') },
        uLift: hoverU.uLift,
        uWidth: { value: px },
        uOpacity: { value: 0 },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: DoubleSide,
    });
    m.userData.alpha = alpha;
    hlMats.push(m);
    const msh = new Mesh(hlGeo, m);
    msh.renderOrder = 10;
    msh.frustumCulled = false;
    return msh;
  }
  const hlGroup = new Group();
  hlGroup.add(hlPass(11.0, 0.13, '#fffdf7'), hlPass(5.0, 0.55, '#fffdf7'), hlPass(2.4, 1.0, '#2a241c'));
  scene.add(hlGroup);

  // ---------- 相机轨道 ----------
  const TOP_PITCH = 1.42;
  const PITCH_MIN = 0.72, PITCH_MAX = 1.50;
  const view = { yaw: 0, pitch: TOP_PITCH, dist: 2.6, target: new Vector3(0, 0, 0) };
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
    requestRender();
  }

  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
  for (let i = 0; i < vIdx.length; i++) {
    if (vIdx[i] === 255) continue;
    const x = pos.getX(i), z = pos.getZ(i);
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
    if (z < bz0) bz0 = z; if (z > bz1) bz1 = z;
  }
  const CX = (bx0 + bx1) / 2, CZ = (bz0 + bz1) / 2;

  const LAND = [];
  for (let i = 0; i < vIdx.length; i += 5) {
    if (vIdx[i] === 255) continue;
    LAND.push(new Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
  }
  let CORNERS = LAND;
  const _v = new Vector3();
  const _right = new Vector3();
  const _up = new Vector3();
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

  function fit(pitch, at) {
    const target = at ? at.clone() : new Vector3(CX, 0, CZ);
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

  // ---------- 交互 ----------
  let drag = null;
  let soloLim = null;
  const pts = new Map();
  let pinch0 = 0, pinchDist0 = 0;
  const GROUND = new Plane(new Vector3(0, 1, 0), 0);
  const _gp = new Vector3();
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
    const [mn, mx] = zoomLimits();
    const nd = Math.max(mn, Math.min(mx, view.dist * (1 + Math.sign(e.deltaY) * 0.11)));
    if (nd === view.dist) return;
    const r = dom.getBoundingClientRect();
    const p = new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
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
  const ray = new Raycaster();
  function pickAt(clientX, clientY) {
    const r = dom.getBoundingClientRect();
    const p = new Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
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

  // ---------- 聚焦与县页模式 ----------
  const bboxCache = new Map();
  function bboxOf(adcode) {
    const key = String(adcode);
    if (bboxCache.has(key)) return bboxCache.get(key);
    let x0 = TC, x1 = -1, z0 = TC, z1 = -1;
    for (let py = 0; py < TC; py++) {
      for (let px = 0; px < TC; px++) {
        const idx = ci[py * TC + px];
        if (idx === 255) continue;
        const row = ciJson[idx];
        if (!row || row[0] !== key) continue;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < z0) z0 = py; if (py > z1) z1 = py;
      }
    }
    const res = x1 < 0 ? null : { x0, x1, z0, z1 };
    bboxCache.set(key, res);
    return res;
  }

  let soloAd = null;
  let soloTarget = null;
  function countyIndexOf(adcode) {
    const s = String(adcode);
    for (let i = 0; i < ciJson.length; i++) if (ciJson[i] && ciJson[i][0] === s) return i;
    return -1;
  }
  function soloCounty(adcode) {
    const idx = countyIndexOf(adcode);
    if (idx < 0) return null;
    disposeDetail();
    soloAd = String(adcode);
    if (curLayer === 'ndvi') setNdviYear(ndviYear, false);
    hoverU.uSolo.value = idx + 1;
    hoverU.uMode.value = 1;
    const b = bboxOf(adcode);
    if (!b) return null;
    const cPts = [];
    for (let i = 0; i < vIdx.length; i++) {
      if (vIdx[i] !== idx) continue;
      cPts.push(new Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
    }
    CORNERS = cPts.length ? cPts : LAND;
    const cxT = ((b.x0 + b.x1) / 2 + 0.5) / TC, cyT = ((b.z0 + b.z1) / 2 + 0.5) / TC;
    soloTarget = new Vector3((cxT - 0.5) * WX, 0, (cyT - 0.5) * WZ);
    activeFocus = true;
    fit(view.pitch, soloTarget);
    place();
    soloLim = {
      x0: (b.x0 / TC - 0.5) * WX - 0.12, x1: ((b.x1 + 1) / TC - 0.5) * WX + 0.12,
      z0: (b.z0 / TC - 0.5) * WZ - 0.12, z1: ((b.z1 + 1) / TC - 0.5) * WZ + 0.12,
    };
    surround.visible = false;
    detail = buildDetail(adcode);
    if (detail) { mat.map = detail.tex; mat.needsUpdate = true; }
    requestRender();
    return { ad: String(adcode), bbox: b };
  }

  let activeFocus = false;
  function focusCounty(adcode) {
    const b = bboxOf(adcode);
    if (!b) return null;
    activeFocus = true;
    const cxT = ((b.x0 + b.x1) / 2 + 0.5) / TC, cyT = ((b.z0 + b.z1) / 2 + 0.5) / TC;
    const span = Math.max((b.x1 - b.x0) / TC * WX, (b.z1 - b.z0) / TC * WZ);
    const home = view.homeDist || view.dist;
    return {
      target: new Vector3((cxT - 0.5) * WX, 0, (cyT - 0.5) * WZ),
      dist: Math.max(home * 0.52, Math.min(home, span * 3.4)),
    };
  }
  function flyTo(dest, ms = 620) {
    if (!dest) return;
    const s = {
      target: view.target.clone(), dist: view.dist, pitch: view.pitch,
      yaw: Math.atan2(Math.sin(view.yaw), Math.cos(view.yaw)),
    };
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

  // ---------- 悬停缓动 ----------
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
    requestRender();
    if (k < 1) requestAnimationFrame(hvTick); else hvRun = false;
  }
  function hvGo(to, dur) {
    hvFrom.lift = hv.lift; hvFrom.dim = hv.dim; hvFrom.fade = hv.fade;
    hvTo.lift = to.lift; hvTo.dim = to.dim; hvTo.fade = to.fade;
    hvDur = dur; hvT0 = performance.now();
    if (!hvRun) { hvRun = true; requestAnimationFrame(hvTick); }
  }
  function setHover(adcode) {
    if (soloAd) return;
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

  // 尺寸变化防抖（>2px 才重建 framebuffer）
  const ro = new ResizeObserver(() => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    if (Math.abs(w - curW) <= 2 && Math.abs(h - curH) <= 2) return;
    curW = w; curH = h;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    hlUniforms.uResolution.value.set(w, h);
    if (soloAd) { fit(view.homePitch || TOP_PITCH, soloTarget || undefined); place(); }
    else if (!activeFocus) {
      fit(view.pitch);
      view.homeTarget = view.target.clone();
      view.homeDist = view.dist;
      view.homePitch = view.pitch;
      place();
    } else {
      requestRender();
    }
  });
  ro.observe(host);

  function resetView() {
    view.yaw = 0;
    if (soloAd) { fit(view.homePitch || TOP_PITCH, soloTarget || undefined); place(); return; }
    flyTo({ target: (view.homeTarget || new Vector3(0, 0, 0)).clone(), dist: view.homeDist || 3.05 });
  }

  function paintOne(ad, col) {
    const at = (a) => (a === String(ad) ? { col, emphasis: 1 } : { col: NONE, emphasis: 0 });
    const o = { skipBorder: true, only: String(ad) };
    lastCountyAt = at; lastOpts = o;
    if (detail && detail.ad === String(ad)) paintDetail(at, o);
    else paint(at, o);
  }

  async function setLayer(name) {
    curLayer = name || 'count';
    if (curLayer === 'ndvi') {
      repaintCurrent();
      await setNdviYear(ndviYear, true);
      setNdviYear(ndviYear, false);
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
    disposeDetail();
    if (curLayer === 'ndvi') setNdviYear(ndviYear, false);
    CORNERS = LAND;
    mat.map = tex;
    mat.needsUpdate = true;
    surround.visible = true;
    requestRender();
  }

  const api = {
    paint, paintOne, setLayer, setNdviYear, preloadNdviLo, soloCounty, resetSolo,
    focusCounty, flyTo, resetView, adcodeAtPoint, setHover, view, SEA, OUT, NONE,
    ndviInfo: () => ({ year: ndviYear, lod: ndviLod, res: ndviData && ndviData.res }),
    snapshot: () => {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    },
    dispose() {
      running = false;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (hovRaf) { cancelAnimationFrame(hovRaf); hovRaf = 0; }
      document.removeEventListener('visibilitychange', onVisChange);
      if (io) io.disconnect();
      ro.disconnect();
      disposeDetail();
      tex.dispose();
      geo.dispose();
      hlGeo.dispose();
      mat.dispose();
      for (const m of hlMats) m.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };

  if (import.meta.env && import.meta.env.DEV) {
    api._dbg = { pickAt, camera, mesh, ray, hoverU, mat, renderer, scene, ci, ciJson, WX, WZ, TC, vIdx, N, place, bboxOf, surfAt, hyOf, hlGeo };
  }

  // 立即提交首帧渲染
  requestRender();
  return api;
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
}
