"""Offline operator commands. Keep credentials and snapshots outside source control."""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3


def snapshot(source, dest):
    if not source.is_file():
        raise ValueError("Database missing")
    with dest.open("xb"):
        pass
    dest.chmod(0o600)
    try:
        with closing(sqlite3.connect(source.resolve().as_uri()+"?mode=ro",uri=True)) as db, closing(sqlite3.connect(dest)) as copy:
            db.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchall()!=[("ok",)] or copy.execute("PRAGMA foreign_key_check").fetchall():
                raise ValueError("Snapshot failed integrity checks")
    except Exception:
        dest.unlink()
        raise


if __name__ == "__main__":
    os.umask(0o077)
    cli=argparse.ArgumentParser()
    commands=cli.add_subparsers(dest="action",required=True)
    key=commands.add_parser("key")
    key.add_argument("account")
    backup=commands.add_parser("snapshot")
    backup.add_argument("source",type=Path)
    backup.add_argument("dest",type=Path)
    args=cli.parse_args()
    if args.action=="key":
        import re
        if not re.fullmatch("[a-z0-9_-]{1,48}",args.account):
            cli.error("Use a lowercase account name, digits, _ or -")
        token=secrets.token_urlsafe(32)
        print("Private key for this member only:",token)
        print("ATLAS_KEYS entry:",json.dumps({args.account:hashlib.sha256(token.encode()).hexdigest()}))
    else:
        snapshot(args.source,args.dest)
