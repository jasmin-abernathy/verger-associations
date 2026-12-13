#!/usr/bin/env python3
"""Refresh the operator-owned public RNA website directory, never a user upload."""
import argparse
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile

DATASET = "https://www.data.gouv.fr/api/1/datasets/repertoire-national-des-associations/"
PUBLIC_SOURCE = "https://www.data.gouv.fr/datasets/repertoire-national-des-associations/"
NAME = re.compile(r"rna_waldec_[0-9]{8}\.zip")
MAX_SIZE = 650_000_000

def fetch(url, *args):
    return subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location",
                           "--proto", "=https", "--proto-redir", "=https",
                           "--connect-timeout", "20", "--max-time", "300", *args, url],
                          check=True, stdout=subprocess.PIPE).stdout

def current_date(output):
    if not output.exists():
        return None
    with sqlite3.connect(output.as_uri()+"?mode=ro", uri=True) as conn:
        rows=conn.execute("SELECT source,snapshot_date FROM metadata").fetchall()
    if len(rows)!=1 or rows[0][0]!=PUBLIC_SOURCE:
        raise ValueError("Existing directory has unrecognized provenance; not overwritten")
    return dt.date.fromisoformat(rows[0][1][:10])

def choose_resource(data):
    if data.get("organization",{}).get("name")!="Ministère de l'intérieur":
        raise ValueError("Unexpected publisher")
    resources=[]
    today=dt.datetime.now(dt.timezone.utc).date()
    for r in data.get("resources",[]):
        name=r.get("title","")
        if not NAME.fullmatch(name):continue
        if r.get("url")!="https://media.interieur.gouv.fr/rna/"+name:continue
        checksum=r.get("checksum") or {}
        if checksum.get("type")!="sha1" or not re.fullmatch(r"[0-9a-f]{40}",checksum.get("value","")):continue
        size=r.get("filesize")
        if not isinstance(size,int) or not 0<size<=MAX_SIZE:continue
        date=dt.date.fromisoformat(r["last_modified"][:10])
        if date>today:continue
        resources.append((date,r))
    if not resources:raise ValueError("No official checked Waldec resource")
    return max(resources,key=lambda item:item[0])

def main(output, importer):
    output=output.resolve()
    data=json.loads(fetch(DATASET,"--max-filesize","5000000"))
    date,resource=choose_resource(data)
    installed=current_date(output)
    if installed is not None and date<=installed:
        print("Existing snapshot remains the newest official checked release:",installed)
        return
    if (dt.datetime.now(dt.timezone.utc).date()-date).days>=120:
        raise ValueError("Newest official checked release is too old; keeping existing directory")
    if os.statvfs(output.parent).f_bavail*os.statvfs(output.parent).f_frsize < 1_500_000_000:
        raise OSError("Insufficient free filesystem space")
    spec=importlib.util.spec_from_file_location("rna_importer",importer)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    with tempfile.TemporaryDirectory(prefix="rna-refresh-",dir=output.parent) as work:
        archive=Path(work)/"waldec.zip"
        fetch(resource["url"],"--max-filesize",str(MAX_SIZE),"-o",str(archive))
        if archive.stat().st_size!=resource["filesize"]:raise ValueError("Unexpected archive size")
        with archive.open("rb") as f:
            digest=hashlib.sha1()
            for block in iter(lambda:f.read(1024*1024),b""):digest.update(block)
        if digest.hexdigest()!=resource["checksum"]["value"]:raise ValueError("Archive checksum mismatch")
        candidate=Path(work)/"candidate.sqlite"
        count=module.import_snapshot(archive,candidate,date.isoformat())
        with sqlite3.connect(candidate.as_uri()+"?mode=ro",uri=True) as conn:
            if conn.execute("PRAGMA quick_check").fetchone()!=("ok",):raise ValueError("SQLite integrity check failed")
        candidate.chmod(0o600)
        os.replace(candidate,output)
        print(f"Imported {count} public RNA/hostname pairs from {date}")

if __name__=="__main__":
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--importer",type=Path,default=Path(__file__).with_name("import-rna-websites.py"))
    args=parser.parse_args()
    main(args.output,args.importer)
