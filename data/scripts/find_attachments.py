#!/usr/bin/env python3
"""从已抓页面里找出附件链接（pdf/xls/doc），按页面 URL 解析相对地址。"""
import json, glob, os, re, sys
from urllib.parse import urljoin
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, "raw")
A = re.compile(r"""(?:href|src)=["']([^"']+\.(?:pdf|xlsx|xls|docx|doc))["']""", re.I)
TITLE = re.compile(r"核销|销号|核减|撤销|隐患点")
out = set(); pages = 0
for f in glob.glob(os.path.join(RAW, "*.html")):
    jf = f[:-5] + ".json"
    if not os.path.exists(jf): continue
    try: rec = json.load(open(jf))
    except Exception: continue
    page = rec.get("final") or rec.get("url") or ""
    title = rec.get("title") or ""
    txt = open(f, encoding="utf-8", errors="ignore").read()
    if not (TITLE.search(title) or TITLE.search(txt[:4000])):
        continue
    n0 = len(out)
    for m in A.finditer(txt):
        out.add(urljoin(page, m.group(1)))
    if len(out) > n0: pages += 1
out = sorted(out)
json.dump(out, open(sys.argv[1], "w"), ensure_ascii=False, indent=1)
print("pages contributing:", pages, "attachments:", len(out))
for u in out[:15]: print("  ", u[:110])
