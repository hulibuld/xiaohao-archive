import urllib.request, gzip, ssl, re, json
CTX=ssl.create_default_context(); CTX.check_hostname=False; CTX.verify_mode=ssl.CERT_NONE
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
def f(u):
    rq=urllib.request.Request(u,headers={"User-Agent":UA,"Accept-Encoding":"gzip"})
    with urllib.request.urlopen(rq,timeout=40,context=CTX) as r:
        raw=r.read()
        if "gzip" in r.headers.get("Content-Encoding",""): raw=gzip.decompress(raw)
        return raw.decode("utf-8","ignore")
t=f("https://data.sx.gov.cn/kf/static/js/app.dcc0e86b.js")
print("LEN",len(t))
cands=set(re.findall(r'["\x27](/[a-zA-Z0-9_\-/]{4,50})["\x27]', t))
api=[c for c in cands if re.search(r'api|data|table|open', c, re.I)]
print("API-ish paths:", len(api))
for c in sorted(api)[:40]: print("  ",c)
print("--- baseURL occurrences:", t.count("baseURL"))
for m in re.finditer(r'baseURL',t):
    print("   ...", t[max(0,m.start()-100):m.start()+120].replace("\n"," "))
