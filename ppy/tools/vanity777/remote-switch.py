#!/usr/bin/env python3
import json, pathlib
NEW="0xc5c9fD43fAb50d17bb68f73b7F8D18917FcB7Ea0"
for path in ["/opt/ppy/deployments/local.json", "/var/www/ppy-app/deployments.json"]:
    p=pathlib.Path(path)
    d=json.loads(p.read_text())
    old=d.get("factory")
    d["factory"]=NEW
    p.write_text(json.dumps(d, indent=2)+"\n")
    print(path, "factory", old, "->", NEW)
