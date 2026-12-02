# -*- coding: utf-8 -*-
"""sieve_landuse.py — 土地利用 / 水体掩码「最小上图面积」制图综合（sieve）。
对 8 类（土地利用）与水体（water-mask）做 8 邻接连通域标记，筛除像素数 < T 的
零散小斑块，被删像素以最近保留像素的类别填充（distance_transform_edt），nodata 不动。
重编码无损 WebP。幂等：始终从 archive-source 的原始备份解码，重复运行不会二次筛除。

正确性红线（与 terrain3d.js 解码对齐）：
  土地利用 nodata 由 alpha<=8 判定 -> 输出 nodata=alpha0；opaque 像素 RGB 必须精确
  等于 8 色之一（terrain3d 用精确 Map 匹配，非最近邻），否则串类。
  水体由红通道 >127 判定 -> 输出 water=[255,255,255] / land=[0,0,0]。

用法: /usr/bin/python3 sieve_landuse.py [--threshold 64] [--root DIR]
"""
import argparse, io, json, os, shutil, time
import numpy as np
from PIL import Image
from scipy import ndimage

PAL = [[58,110,64],[168,196,120],[222,201,126],[188,110,102],
       [214,205,188],[169,198,216],[126,178,168],[220,214,200]]
NAMES = ['林地','草地','耕地','建设用地','裸地','永久水体','湿地','其他']
STRUCT = np.ones((3,3), bool)


def decode_landuse(path):
    a = np.array(Image.open(path).convert('RGBA'))
    H, W = a.shape[:2]
    al = a[...,3]
    key = (a[...,0].astype(np.int32)<<16)|(a[...,1].astype(np.int32)<<8)|a[...,2].astype(np.int32)
    cls = np.full((H,W), 255, np.uint8)
    for i,p in enumerate(PAL):
        cls[(al>8)&(key==((p[0]<<16)|(p[1]<<8)|p[2]))] = i
    # opaque 但非精确 8 色 -> 不应存在；断言
    opaque = al>8
    matched = np.zeros((H,W), bool)
    for p in PAL:
        matched |= key==((p[0]<<16)|(p[1]<<8)|p[2])
    assert not (opaque & ~matched).any(), '存在 opaque 非调色板像素，解码会串类'
    return cls, (H,W)


def encode_landuse(cls):
    H, W = cls.shape
    rgb = np.zeros((H,W,3), np.uint8)
    for i,p in enumerate(PAL):
        rgb[cls==i] = p
    alpha = np.where(cls==255, 0, 255).astype(np.uint8)
    rgba = np.dstack([rgb, alpha])
    pim = Image.fromarray(rgba, 'RGBA')
    buf = io.BytesIO(); pim.save(buf, 'WEBP', lossless=True, quality=100, method=6)
    return buf.getvalue()


def sieve_classes(cls, T, fill='nearest'):
    """筛除每类 <T 像素连通域；nodata(255) 不动。
    fill=nearest  : 被删像素填最近保留像素类（背景林地主导→林地膨胀）。
    fill=open     : 逐斑块看边界保留类，优先开敞地（草/耕/裸，其中草/裸更优先），
                    四周全林地才填林地→抑制林地膨胀、保留开敞地。
    fill=grassbare: 逐斑块一律填草地或裸地（原裸/湿→裸，其余→草）→最大化草裸。
    fill=protect  : 林/草/耕/裸 的小斑完全不筛，只筛 建设/水/湿 小斑→字面保留草裸耕。
    """
    H, W = cls.shape
    keep = np.ones((H,W), bool)
    removed_comp = 0
    out = cls.copy()
    PROTECT = {0,1,2,4}; OPEN = {1,2,4}; PREFER = {1,4}
    local_fill = fill in ('open','grassbare')
    for c in range(8):
        if fill=='protect' and c in PROTECT: continue
        m = (cls==c)
        if not m.any(): continue
        lab, n = ndimage.label(m, structure=STRUCT)
        sizes = np.bincount(lab.ravel())
        small = np.where((sizes>0)&(sizes<T))[0]
        small = small[small!=0]
        if not len(small): continue
        rm = np.isin(lab, small)
        keep &= ~rm
        removed_comp += len(small)
        if local_fill:
            objs = ndimage.find_objects(lab)
            for cid in small:
                sl = objs[cid-1]
                if fill=='grassbare':
                    fc = 4 if c in (4,6) else 1
                else:
                    # 包围盒局部膨胀取边界保留类，避免全图 O(H*W) 每斑块
                    pad = (slice(max(0,sl[0].start-1), min(H,sl[0].stop+1)),
                           slice(max(0,sl[1].start-1), min(W,sl[1].stop+1)))
                    submask = (lab[pad]==cid)
                    ring = ndimage.binary_dilation(submask, structure=STRUCT) & ~submask
                    bc = cls[pad][ring & keep[pad]]; bc = bc[bc!=255]
                    pref = bc[np.isin(bc, list(PREFER))]
                    opn  = bc[np.isin(bc, list(OPEN))]
                    pool = pref if len(pref) else (opn if len(opn) else bc)
                    fc = int(np.bincount(pool).argmax()) if len(pool) else 0
                out[sl][lab[sl]==cid] = fc
    keep[cls==255] = True
    removed_px = int((~keep).sum())
    if removed_px and not local_fill:
        idx = ndimage.distance_transform_edt(~keep, return_distances=False, return_indices=True)
        out = cls[idx[0], idx[1]]
        out[cls==255] = 255
    return out, removed_comp, removed_px


def decode_water(path):
    a = np.array(Image.open(path).convert('RGB'))
    return (a[...,0]>127), a.shape[:2]


def encode_water(w):
    rgb = np.zeros((w.shape[0], w.shape[1], 3), np.uint8)
    rgb[w] = [255,255,255]
    buf = io.BytesIO(); Image.fromarray(rgb, 'RGB').save(buf, 'WEBP', lossless=True, quality=100, method=6)
    return buf.getvalue()


def sieve_water(w, T):
    lab, n = ndimage.label(w, structure=STRUCT)
    sizes = np.bincount(lab.ravel())
    small = np.where((sizes>0)&(sizes<T))[0]; small = small[small!=0]
    rm = np.isin(lab, small)
    out = w & ~rm
    return out, len(small), int(rm.sum()), int(n)


def backup_once(src, bak):
    if not os.path.exists(bak):
        shutil.copy2(src, bak)
        print('backup created:', bak)
    else:
        print('backup exists (decode from pristine):', bak)
    return bak


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--threshold', type=int, default=64)
    ap.add_argument('--fill', choices=['nearest','open','grassbare','protect'], default='nearest')
    ap.add_argument('--res', type=int, default=3072, choices=[3072,2048,1536])
    ap.add_argument('--root', default='/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026')
    a = ap.parse_args()
    T = a.threshold
    root = a.root
    data = f'{root}/web/data'
    arch = f'{root}/archive-source'
    os.makedirs(arch, exist_ok=True)
    t0 = time.time()

    # ---- 土地利用 ----
    lu_src = f'{data}/layer-landuse.webp'
    lu_bak = backup_once(lu_src, f'{arch}/layer-landuse-presieve.webp')
    lu_orig_bytes = os.path.getsize(lu_bak)
    cls, (H,W) = decode_landuse(lu_bak)
    assert (H,W)==(3072,3072), f'土地利用尺寸异常 {H}x{W}'
    pre_counts = {i:int((cls==i).sum()) for i in range(8)}
    out, rcomp, rpx = sieve_classes(cls, T, a.fill)
    changed = int((out!=cls).sum())
    if a.res != 3072:
        out = np.array(Image.fromarray(out).resize((a.res, a.res), Image.NEAREST))
    enc = encode_landuse(out)
    # 断言：重编码后解码回类别，opaque 精确 8 色、nodata alpha0
    chk = np.array(Image.open(io.BytesIO(enc)).convert('RGBA'))
    assert chk.shape[:2]==(a.res, a.res)
    assert set(np.unique(chk[...,3]).tolist()) <= {0,255}, 'alpha 非 0/255'
    ck = (chk[...,0].astype(np.int32)<<16)|(chk[...,1].astype(np.int32)<<8)|chk[...,2].astype(np.int32)
    palset = {(p[0]<<16)|(p[1]<<8)|p[2] for p in PAL}
    op = chk[...,3]>8
    assert all(int(k) in palset for k in np.unique(ck[op])), '输出含非调色板 opaque 色 -> 会串类'
    assert len(enc) < lu_orig_bytes, '土地利用未减小'
    with open(lu_src,'wb') as f: f.write(enc)
    post_counts = {i:int((out==i).sum()) for i in range(8)}
    nvalid = int((out!=255).sum())
    print(f'[landuse] T={T} fill={a.fill} res={a.res} removed_comp={rcomp} changed_px={changed} ({changed/(H*W)*100:.2f}%) '
          f'bytes {lu_orig_bytes}->{len(enc)} (save {100-len(enc)/lu_orig_bytes*100:.1f}%)')

    # ---- 水体掩码 ----
    wm_src = f'{data}/water-mask.webp'
    wm_bak = backup_once(wm_src, f'{arch}/water-mask-presieve.webp')
    wm_orig_bytes = os.path.getsize(wm_bak)
    w, (wh,ww) = decode_water(wm_bak)
    assert (wh,ww)==(3072,3072), f'水体尺寸异常 {wh}x{ww}'
    wout, wrcomp, wrpx, wtotal = sieve_water(w, T)
    wenc = encode_water(wout)
    wchk = np.array(Image.open(io.BytesIO(wenc)).convert('RGB'))
    assert set(np.unique(wchk[...,0]).tolist()) <= {0,255}, '水体输出非黑白'
    assert len(wenc) < wm_orig_bytes, '水体未减小'
    with open(wm_src,'wb') as f: f.write(wenc)
    print(f'[water]   T={T} total_comp={wtotal} removed_comp={wrcomp} removed_px={wrpx} ({wrpx/(wh*ww)*100:.2f}%) '
          f'bytes {wm_orig_bytes}->{len(wenc)} (save {100-len(wenc)/wm_orig_bytes*100:.1f}%)')

    # ---- 报告（归档，站点不加载）----
    shares = []
    for i in range(8):
        n = post_counts[i]
        shares.append({'key':i,'name':NAMES[i],'rgb':PAL[i],'px':n,
                       'pct_of_valid': round(n/nvalid*100,2) if nvalid else 0.0})
    report = {
        'threshold_px': T,
        'fill_rule': a.fill,
        'output_res': a.res,
        'approx_min_mapping_unit_km2': round(T*(5.0/3072*97.0)*(4.25/3072*111.0),3),
        'gsd_m_per_px': round(5.0/a.res*97000,1),
        'landuse': {'orig_bytes':lu_orig_bytes,'new_bytes':len(enc),
                    'removed_components':rcomp,'changed_px':changed,
                    'changed_pct':round(changed/(H*W)*100,2),
                    'coverage_pct':round(nvalid/(H*W)*100,2),'classes':shares},
        'water_mask': {'orig_bytes':wm_orig_bytes,'new_bytes':len(wenc),
                       'total_components':wtotal,'removed_components':wrcomp,
                       'removed_px':wrpx,'removed_pct':round(wrpx/(wh*ww)*100,2)},
        'note': '制图综合：筛除小于阈值的零散斑块，被删像素并入最近主导类；nodata 不动。非逐像素忠实原始分类。',
        'built': time.strftime('%Y-%m-%d'),
    }
    with open(f'{arch}/sieve-report.json','w') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print('report:', f'{arch}/sieve-report.json')
    print('elapsed', round(time.time()-t0,1),'s')


if __name__ == '__main__':
    main()