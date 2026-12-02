#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从已抓取的公告详情里抽取核销清单行。规则：12 位浙江隐患点编号(33xxxx...)为锚点，
按表头关键词映射列，兼容两行合并表头。输出 out/delisted-rows.csv。"""
import json, glob, os, re, csv, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, "raw")
OUT = os.path.join(BASE, "out")

CODE = re.compile(r"\b(33\d{10})\b")
COLS = [
    ("code",        [r"隐患点编号", r"^编号$", r"原隐患点编号", r"灾害点编号"]),
    ("name",        [r"隐患点名称", r"^名称$", r"原地质灾害隐患点名称", r"原隐患点名称", r"灾害点名称"]),
    ("town",        [r"乡镇", r"属地", r"镇（街）", r"所在乡镇"]),
    ("type",        [r"隐患类型", r"灾害类型", r"类型"]),
    ("scale",       [r"隐患规模", r"隐患点规模", r"规模"]),
    ("threat_hh",   [r"威胁户数"]),
    ("threat_pp",   [r"威胁人数", r"原威胁人数"]),
    ("threat_obj",  [r"威胁对象"]),
    ("condition",   [r"核销条件", r"核销原因", r"核销理由", r"销号原因", r"核减原因", r"销号条件"]),
    ("memo",        [r"备注"]),
]

def norm(s):
    return re.sub(r"[\s\u3000\xa0]+", "", s or "")

def map_header(cells):
    """返回 {field: col_index}"""
    idx = {}
    hn = [norm(c) for c in cells]
    for field, pats in COLS:
        for i, c in enumerate(hn):
            if not c:
                continue
            for p in pats:
                if re.search(p, c):
                    idx.setdefault(field, i)
                    break
            if field in idx:
                break
    return idx

def extract(rec):
    rows = []
    for tb in (rec.get("tables") or []):
        if not tb:
            continue
        # 找表头所在行：含"编号"或含编号关键字
        hidx = None
        for i, r in enumerate(tb[:4]):
            joined = norm(" ".join(r))
            if re.search(r"编号|隐患点名称", joined):
                hidx = i
                break
        if hidx is None:
            continue
        header = tb[hidx][:]
        # 两行合并表头：下一行是子表头（威胁户数/威胁人数）
        if hidx + 1 < len(tb):
            nxt = tb[hidx + 1]
            if any(re.search(r"户数|人数|规模|类型", norm(c)) for c in nxt) and not any(CODE.search(norm(c)) for c in nxt):
                merged = []
                for j in range(max(len(header), len(nxt))):
                    a = header[j] if j < len(header) else ""
                    b = nxt[j] if j < len(nxt) else ""
                    merged.append((a + b) if norm(b) else a)
                header = merged
                hidx += 1
        idx = map_header(header)
        if "code" not in idx:
            # 退化：任意列出现编号即认为该列是编号
            for i, r in enumerate(tb):
                if any(CODE.search(norm(c)) for c in r):
                    idx["code"] = next(j for j, c in enumerate(r) if CODE.search(norm(c)))
                    break
        body = tb[hidx + 1:]
        for r in body:
            cells = [c for c in r]
            m = None
            ci = idx.get("code")
            if ci is not None and ci < len(cells):
                m = CODE.search(norm(cells[ci]))
            if not m:
                for j, c in enumerate(cells):
                    m = CODE.search(norm(c))
                    if m:
                        ci = j
                        break
            if not m:
                continue
            g = lambda f: (cells[idx[f]] if f in idx and idx[f] < len(cells) else "")
            rows.append({
                "code": m.group(1),
                "name": norm(g("name")),
                "town": norm(g("town")),
                "type": norm(g("type")),
                "scale": norm(g("scale")),
                "threat_hh": norm(g("threat_hh")),
                "threat_pp": norm(g("threat_pp")),
                "threat_obj": norm(g("threat_obj")),
                "condition": norm(g("condition")),
                "memo": norm(g("memo")),
                "src_url": rec.get("url", ""),
                "src_title": rec.get("title", ""),
                "issued": rec.get("date_hint", ""),
            })
    return rows

if __name__ == "__main__":
    fs = [f for f in glob.glob(os.path.join(RAW, "*.json"))
          if re.fullmatch(r"[0-9a-f]{16}.json", os.path.basename(f))]
    allrows = []
    per = []
    for f in fs:
        rec = json.load(open(f))
        if rec.get("error"):
            continue
        rs = extract(rec)
        seen = set()
        uniq = []
        for r in rs:
            k = (r["code"], r["src_url"])
            if k in seen:
                continue
            seen.add(k)
            uniq.append(r)
        if uniq:
            per.append((rec.get("title","")[:45], len(uniq), rec.get("n_tables",0), rec.get("url","")[:55]))
        allrows += uniq
    # 去重：同编号同来源
    seen = set(); rows = []
    for r in allrows:
        k = (r["code"], r["src_url"])
        if k in seen: continue
        seen.add(k); rows.append(r)
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "delisted-rows.csv"), "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else ["code"])
        w.writeheader(); w.writerows(rows)
    print("pages scanned:", len(fs))
    print("pages with rows:", len(per))
    print("total rows:", len(rows), "| unique codes:", len(set(r["code"] for r in rows)))
    print()
    for t, n, nt, u in per:
        print("%3d  tbl=%d  %-46s %s" % (n, nt, t, u))
