#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发现浙江省县级地质灾害隐患点核销公告的列表页与详情页。
不猜 URL：从每个县区政府站首页/搜索/栏目入口出发，抓链接，按标题关键词过滤。
"""
import urllib.request, urllib.parse, gzip, ssl, re, json, os, time, sys
from html.parser import HTMLParser

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Accept-Encoding": "gzip, deflate",
    })
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
        raw = r.read()
        enc = r.headers.get("Content-Encoding", "")
        if "gzip" in enc:
            raw = gzip.decompress(raw)
        ctype = r.headers.get("Content-Type", "")
        html = None
        for cs in ["utf-8", "gb18030", "gbk"]:
            try:
                html = raw.decode(cs)
                break
            except Exception:
                continue
        return r.status, r.geturl(), html or raw.decode("utf-8", "ignore")

class LinkParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self._href = None
        self._text = []
    def handle_starttag(self, tag, attrs):
        if tag == "a":
            d = dict(attrs)
            self._href = d.get("href")
            self._text = []
    def handle_data(self, data):
        if self._href is not None:
            self._text.append(data)
    def handle_endtag(self, tag):
        if tag == "a" and self._href is not None:
            t = re.sub(r"\s+", "", "".join(self._text))
            if t:
                self.links.append((self._href, t))
            self._href = None

KEY = re.compile(r"(核销|销号|核减|撤销|隐患点)")

def links_of(url):
    st, final, html = fetch(url)
    p = LinkParser(); p.feed(html)
    out = []
    for href, text in p.links:
        if not KEY.search(text):
            continue
        out.append((urllib.parse.urljoin(final, href), text))
    return out, final

if __name__ == "__main__":
    seeds = json.loads(sys.argv[1])
    res = {}
    for u in seeds:
        try:
            ls, final = links_of(u)
            res[u] = {"final": final, "hits": ls[:60]}
            print(f"OK {u} -> {len(ls)} hits (final={final})")
        except Exception as e:
            res[u] = {"error": f"{type(e).__name__}: {e}"}
            print(f"ERR {u} -> {type(e).__name__}: {e}")
        time.sleep(0.3)
    json.dump(res, open(sys.argv[2], "w"), ensure_ascii=False, indent=1)
