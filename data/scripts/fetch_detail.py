#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""抓取核销公告详情页：保存原始 HTML + 提取正文文本 + 提取所有表格。"""
import urllib.request, gzip, ssl, re, json, os, sys, time, hashlib
from lxml import html as LH

CTX = ssl.create_default_context(); CTX.check_hostname=False; CTX.verify_mode=ssl.CERT_NONE
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, "raw")

def fetch(url, timeout=30):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Accept-Encoding": "gzip, deflate",
    })
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
        raw = r.read()
        if "gzip" in r.headers.get("Content-Encoding",""):
            raw = gzip.decompress(raw)
        return r.status, r.geturl(), raw, r.headers.get("Content-Type","")

def decode(raw, ctype):
    for cs in ["utf-8", "gb18030", "gbk"]:
        try:
            t = raw.decode(cs)
            if t.count("\ufffd") < 20:
                return t
        except Exception:
            continue
    return raw.decode("utf-8","ignore")

def clean_text(node):
    for bad in node.xpath(".//script|.//style"):
        bad.getparent().remove(bad)
    t = node.text_content()
    t = t.replace("\u3000"," ").replace("\xa0"," ")
    t = re.sub(r"[ \t]+"," ",t)
    t = re.sub(r"\n\s*\n+","\n",t)
    return t.strip()

def tables_of(doc):
    out = []
    for tb in doc.xpath("//table"):
        rows = []
        for tr in tb.xpath(".//tr"):
            cells = [clean_text(td) for td in tr.xpath("./td|./th")]
            if any(cells):
                rows.append(cells)
        if rows:
            out.append(rows)
    return out

def body_node(doc):
    # 常见正文容器
    for xp in ["//div[contains(@class,'article')]","//div[contains(@class,'content')]",
               "//div[contains(@id,'zoom')]","//div[contains(@class,'TRS_Editor')]",
               "//div[@id='barrierfree_container']","//div[contains(@class,'main')]","//body"]:
        ns = doc.xpath(xp)
        if ns:
            best = max(ns, key=lambda n: len(clean_text(n)))
            if len(clean_text(best)) > 200:
                return best
    return doc.xpath("//body")[0]

def handle(url, force=False):
    key = hashlib.md5(url.encode()).hexdigest()[:16]
    fh = os.path.join(RAW, key + ".html")
    fj = os.path.join(RAW, key + ".json")
    if os.path.exists(fj) and not force:
        return json.load(open(fj))
    rec = {"url": url, "key": key}
    try:
        st, final, raw, ctype = fetch(url)
        rec.update({"status": st, "final": final, "ctype": ctype, "bytes": len(raw)})
        if ".pdf" in (final or "").lower() or "pdf" in ctype.lower():
            rec["skip"] = "pdf"
            open(os.path.join(RAW, key+".pdf"),"wb").write(raw)
        else:
            txt = decode(raw, ctype)
            open(fh,"w",encoding="utf-8").write(txt)
            doc = LH.fromstring(txt)
            title = (doc.xpath("//title/text()") or [""])[0].strip()
            body = body_node(doc)
            rec["title"] = title
            rec["text"] = clean_text(body)[:20000]
            rec["tables"] = tables_of(doc)
            rec["n_tables"] = len(rec["tables"])
            # 发布日期
            m = re.search(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})", rec["text"][:400])
            if m:
                rec["date_hint"] = "%s-%02d-%02d" % (m.group(1), int(m.group(2)), int(m.group(3)))
    except Exception as e:
        rec["error"] = "%s: %s" % (type(e).__name__, e)
    json.dump(rec, open(fj,"w"), ensure_ascii=False)
    return rec

if __name__ == "__main__":
    urls = json.load(open(sys.argv[1]))
    if isinstance(urls, dict): urls = list(urls.keys())
    urls = [u[0] if isinstance(u, (list, tuple)) else u for u in urls]
    force = len(sys.argv) > 2 and sys.argv[2] == "force"
    ok = err = 0
    for u in urls:
        r = handle(u, force)
        if r.get("error") or r.get("skip"):
            err += 1
            print("ERR", (r.get("error") or r.get("skip"))[:70], u[:90])
        else:
            ok += 1
            print("OK  tbl=%d len=%5d  %-38s %s" % (r.get("n_tables",0), len(r.get("text","")), (r.get("title") or "")[:38], u[:70]))
        time.sleep(0.2)
    print("=== ok=%d err=%d ===" % (ok, err))
