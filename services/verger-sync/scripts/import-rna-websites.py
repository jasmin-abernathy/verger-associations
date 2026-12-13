#!/usr/bin/env python3
"""Import the official RNA Waldec snapshot on the trusted server, never from a user upload."""
import argparse
import csv
import datetime as dt
import io
import ipaddress
import os
import re
import sqlite3
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

SOURCE = "https://www.data.gouv.fr/datasets/repertoire-national-des-associations/"
RNA = re.compile(r"W[0-9]{9}")

def hostname(value):
    value = value.strip()
    if not value or any(c.isspace() for c in value):
        return None
    try:
        url = urlsplit(value if "://" in value else "https://" + value)
        if url.scheme not in ("http", "https") or url.username or url.password or url.port or url.path not in ("", "/") or url.query or url.fragment or not url.hostname:
            return None
        host = url.hostname.encode("idna").decode("ascii").lower()
        if len(host) > 253 or "." not in host or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in host.split(".")):
            return None
        if host.split(".")[-1] in {"localhost","local","invalid","test","example"}:
            return None
        try:
            ipaddress.ip_address(host)
            return None
        except ValueError:
            return host
    except (ValueError, UnicodeError):
        return None

def rows(stream):
    # The official flat files are semicolon-delimited; detect alternate CSV delimiters.
    first = stream.readline()
    if not first:
        raise ValueError("Empty RNA file")
    delimiter = ";" if first.count(";") >= first.count(",") else ","
    import itertools
    reader = csv.DictReader(itertools.chain([first], stream), delimiter=delimiter)
    fields = {f.strip().lower(): f for f in reader.fieldnames or []}
    if not {"id", "siteweb", "date_disso", "position"} <= fields.keys():
        raise ValueError("Unexpected RNA Waldec schema (id, siteweb, date_disso, position required)")
    for row in reader:
        identifier = (row.get(fields["id"]) or "").strip().upper()
        if not RNA.fullmatch(identifier):
            continue
        # Official Waldec uses A/D/S for active/dissolved/deleted, and
        # 0001-01-01 for the absence of a dissolution date.
        if (row.get(fields["position"]) or "").strip() != "A":
            continue
        dissolved = (row.get(fields["date_disso"]) or "").strip()
        if dissolved and dissolved not in ("0000-00-00","00000000","0001-01-01"):
            continue
        host = hostname(row.get(fields["siteweb"]) or "")
        if host:
            yield identifier, host

def import_snapshot(input_path, output_path, date):
    date = dt.date.fromisoformat(date)
    if not 0 <= (dt.date.today() - date).days < 120:
        raise ValueError("The official source date must be within the last 120 days")
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True,exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="rna-",dir=output_path.parent)
    os.close(fd)
    try:
        conn = sqlite3.connect(tmp)
        with conn:
            conn.executescript("CREATE TABLE metadata(source TEXT NOT NULL,snapshot_date TEXT NOT NULL); CREATE TABLE websites(rna TEXT NOT NULL,hostname TEXT NOT NULL,PRIMARY KEY(rna,hostname)); CREATE INDEX websites_hostname ON websites(hostname);")
            conn.execute("INSERT INTO metadata VALUES (?,?)",(SOURCE,date.isoformat()+"T00:00:00Z"))
            def consume(stream):
                conn.executemany("INSERT OR IGNORE INTO websites VALUES (?,?)",rows(stream))
            if zipfile.is_zipfile(input_path):
                with zipfile.ZipFile(input_path) as archive:
                    members=[m for m in archive.infolist() if not m.is_dir() and m.filename.lower().endswith(".csv")]
                    if not members:
                        raise ValueError("No CSV found in RNA archive")
                    for member in members:
                        with archive.open(member) as source, io.TextIOWrapper(source,encoding="utf-8-sig",errors="strict",newline="") as stream:
                            consume(stream)
            else:
                with open(input_path,encoding="utf-8-sig",newline="") as stream:
                    consume(stream)
            count = conn.execute("SELECT COUNT(*) FROM websites").fetchone()[0]
            if not count:
                raise ValueError("No usable official websites; previous directory preserved")
        conn.close()
        os.chmod(tmp,0o640)
        os.replace(tmp,output_path)
        return count
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)

if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file",help="Official rna_waldec CSV or ZIP obtained from data.gouv.fr")
    parser.add_argument("--snapshot-date",required=True,help="Date published by the official source, YYYY-MM-DD (not download date)")
    parser.add_argument("--output",required=True,help="Server-controlled SQLite file, outside the web root")
    args=parser.parse_args()
    print(f"{import_snapshot(args.file,args.output,args.snapshot_date)} public RNA/hostname pairs imported.")
