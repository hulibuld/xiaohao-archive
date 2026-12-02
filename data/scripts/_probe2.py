import urllib.request, gzip, ssl, json, socket
CTX=ssl.create_default_context(); CTX.check_hostname=False; CTX.verify_mode=ssl.CERT_NONE
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
base="https://data.sx.gov.cn"
paths=["/kf/api/table/detail/255008","/kf/api/open/table/255008","/kfapi/table/255008",
 "/kf/api/dataSet/detail/255008","/kf/api/tableInfo/255008","/kf/api/table/255008/column",
 "/kf/open/api/table/detail/255008","/kfapi/open/table/detail/255008"]
for p in paths:
    try:
        rq=urllib.request.Request(base+p,headers={"User-Agent":UA,"Accept":"application/json","Accept-Encoding":"gzip"})
        with urllib.request.urlopen(rq,timeout=8,context=CTX) as r:
            raw=r.read()
            if "gzip" in r.headers.get("Content-Encoding",""): raw=gzip.decompress(raw)
            print("OK",r.status,p,raw[:150])
    except Exception as e:
        print("--",p,type(e).__name__,str(e)[:40])
