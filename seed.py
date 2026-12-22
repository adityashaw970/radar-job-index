"""Prepare public employer names and domains from the attributed directory.
Input rows are name, website, sector, source and country. Never read a user DB.
"""
import csv, gzip, re, sys
from pathlib import Path
from urllib.parse import urlsplit

rows=set()
def add(name,host,priority):
    if not host or not re.fullmatch(r'(?:[a-z0-9-]+\.)+[a-z]{2,}',host):
        return
    name=" ".join(name.split())
    if not name or len(name)>200 or "@" in name: return
    rows.add((host,name,int(priority)))

with gzip.open(sys.argv[1],'rt',encoding='utf8',newline='') as source:
    for name,url,sector,origin,country in csv.reader(source):
        if origin=="BigPicture 2023 Q4":
            add(name,urlsplit(url).hostname,sector=="tech" or country=="IN")
for line in Path(sys.argv[2]).read_text(encoding="utf8").splitlines():
    if line.strip() and not line.startswith("["):
        name,host=line.strip().rsplit(" ",1)
        add(name,host,2)

payload="".join("%s\t%s\t%d\n"%row for row in sorted(rows))
Path("domains.tsv.gz").write_bytes(gzip.compress(payload.encode(),compresslevel=6,mtime=0))
print(len(rows),"public name and domain pairs")