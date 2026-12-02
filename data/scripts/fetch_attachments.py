#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""跟进核销公告的附件：PDF(x)、DOC(X)、XLS(X)。抽出文本与表格行，存 raw/att_*.json"""
import os, re, json, glob, ssl, gzip, urllib.request, hashlib, zipfile, io, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, "raw")
CTX = ssl.create_default_context(); CTX.check_hostname=False; CTX.verify_mode=ssl.CERT_NONE
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

def dl(url, timeout=40):
    rq = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*", "Accept-Encoding": "gzip, deflate"})
    with urllib.request.urlopen(rq, timeout=timeout, context=CTX) as r:
        raw = r.read()
        if "gzip" in r.headers.get("Content-Encoding", ""):
            raw = gzip.decompress(raw)
        return raw, r.headers.get("Content-Type","")

def pdf_text(raw):
    from pypdf import PdfReader
    rd = PdfReader(io.BytesIO(raw))
    out = []
    for p in rd.pages:
        try:
            out.append(p.extract_text() or "")
        except Exception:
            out.append("")
    return "\n".join(out)

def xlsx_rows(raw):
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
    res = []
    for ws in wb.worksheets:
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = ["" if c is None else str(c).strip() for c in row]
            if any(cells):
                rows.append(cells)
        if rows:
            res.append({"sheet": ws.title, "rows": rows})
    return res

def docx_text(raw):
    import docx
    d = docx.Document(io.BytesIO(raw))
    parts = [p.text for p in d.paragraphs]
    for t in d.tables:
        for r in t.rows:
            parts.append("\t".join(c.text.strip() for c in r.cells))
    return "\n".join(parts)

def handle(url):
    key = "att_" + hashlib.md5(url.encode()).hexdigest()[:16]
    fj = os.path.join(RAW, key + ".json")
    if os.path.exists(fj):
        return json.load(open(fj))
    rec = {"url": url, "kind": "att"}
    try:
        raw, ctype = dl(url)
        low = url.lower()
        rec["bytes"] = len(raw)
        if low.endswith(".pdf") or "pdf" in ctype.lower():
            rec["ref"] = pdf_text(raw)
        elif low.endswith(".xlsx") or low.endswith(".xls"):
            if zipfile.is_zipfile(io.BytesIO(raw)):
                rec["sheets"] = xlsx_rows(raw)
            else:
                rec["error"] = "legacy-xls-unsupported"
        elif low.endswith(".docx"):
            rec["ref"] = docx_text(raw)
        else:
            rec["skip"] = ctype
    except Exception as e:
        rec["error"] = "%s: %s" % (type(e).__name__, e)
    json.dump(rec, open(fj, "w"), ensure_ascii=False)
    return rec

if __name__ == "__main__":
    urls = json.load(open(sys.argv[1]))
    ok = err = 0
    for u in urls:
        r = handle(u)
        if r.get("error") or r.get("skip"):
            err += 1; print("ERR", (r.get("error") or r.get("skip"))[:60], u[:80])
        else:
            n = len(r.get("ref") or "")
            print("OK ref=%5d %s" % (n, u[:90]))
            ok += 1
    print("ok=%d err=%d" % (ok, err))
