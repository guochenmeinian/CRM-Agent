#!/usr/bin/env python3
"""
Official Salesforce CRMArena-Pro data manager (B2B & B2C):
  1. download <dir> : Fetch b2b/b2c schemas and single-turn / interactive task splits from Hugging Face (Salesforce/CRMArenaPro).
  2. snapshot <dir> : Build local read-only SQLite snapshots (b2b.sqlite, b2c.sqlite) from official local_data/*.db for table inspection.
"""
from __future__ import annotations

import json
import re
import sqlite3
import sys
import tempfile
import urllib.request
from pathlib import Path

HF_BASE = "https://huggingface.co/datasets/Salesforce/CRMArenaPro/resolve/main"
HF_FILES = (
    "b2b_schema.json",
    "b2c_schema.json",
    "tasks_b2b.json",
    "tasks_b2b_interactive.json",
    "tasks_b2c.json",
    "tasks_b2c_interactive.json",
)

SNAPSHOTS = {
    "b2b": ("crmarenapro_b2b_data.db", "b2b_schema.json", "b2b.sqlite"),
    "b2c": ("crmarenapro_b2c_data.db", "b2c_schema.json", "b2c.sqlite"),
}


def quote_ident(name: str) -> str:
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise ValueError(f"Unsafe identifier: {name}")
    return f'"{name}"'


def cell_value(v):
    if v is None or isinstance(v, (str, int, float)):
        return v
    if isinstance(v, bool):
        return 1 if v else 0
    return json.dumps(v, ensure_ascii=False)


def clean_schema(schema_defs: list[dict]) -> list[dict]:
    """Mirrors crm_sandbox/data/assets.py _clean_fields_in_schemas."""
    out = []
    for item in schema_defs:
        fields = item.get("fields")
        if isinstance(fields, dict):
            fields = {k: v for k, v in fields.items() if v is not None}
        out.append({"object": item["object"], "fields": fields or {}})
    return out


def build_sqlite(target_path: Path, schema_defs: list[dict], source_db: Path) -> dict[str, int]:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    counts: dict[str, int] = {}
    src = sqlite3.connect(source_db.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    src.row_factory = sqlite3.Row
    try:
        src_tables = {
            r[0]
            for r in src.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        }
        with tempfile.TemporaryDirectory(dir=target_path.parent) as tmp:
            tmp_db = Path(tmp) / "build.sqlite"
            conn = sqlite3.connect(tmp_db)
            try:
                # Ship a single file readable by the runtime user without writable WAL sidecars.
                conn.execute("PRAGMA journal_mode=DELETE")
                conn.execute(
                    "CREATE TABLE _meta (table_name TEXT PRIMARY KEY, description TEXT, fields_json TEXT)"
                )
                for obj in clean_schema(schema_defs):
                    table = obj["object"]
                    field_map = dict(obj["fields"])
                    rows = [dict(r) for r in src.execute(f"SELECT * FROM {quote_ident(table)}")] if table in src_tables else []
                    canonical = {k.casefold(): k for k in field_map}
                    norm_rows = [
                        {canonical.setdefault(k.casefold(), k): v for k, v in r.items() if k != "attributes"}
                        for r in rows
                    ]
                    for k in canonical.values():
                        field_map.setdefault(k, k)
                    if not field_map:
                        field_map = {"Id": "Record ID"}
                    cols = list(field_map.keys())
                    col_defs = ", ".join(
                        f"{quote_ident(c)} TEXT PRIMARY KEY" if c == "Id" else quote_ident(c)
                        for c in cols
                    )
                    conn.execute(f"CREATE TABLE {quote_ident(table)} ({col_defs})")
                    conn.execute(
                        "INSERT INTO _meta VALUES (?, ?, ?)",
                        (table, f"{table} ({len(cols)} fields)", json.dumps(field_map, ensure_ascii=False)),
                    )
                    if norm_rows:
                        placeholders = ", ".join("?" for _ in cols)
                        conn.executemany(
                            f"INSERT OR REPLACE INTO {quote_ident(table)} VALUES ({placeholders})",
                            ([cell_value(r.get(c)) for c in cols] for r in norm_rows),
                        )
                    counts[table] = len(norm_rows)
                conn.commit()
            finally:
                conn.close()
            tmp_db.replace(target_path)
    finally:
        src.close()
    return counts


def cmd_download(data_dir: Path, force: bool = False) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    for fname in HF_FILES:
        dest = data_dir / fname
        if dest.is_file() and dest.stat().st_size and not force:
            print(f"[skip] {dest} already exists ({dest.stat().st_size} bytes)")
            continue
        url = f"{HF_BASE}/{fname}"
        print(f"[download] {url} -> {dest}")
        tmp = dest.with_suffix(".part")
        urllib.request.urlretrieve(url, tmp)
        rows = json.loads(tmp.read_text("utf-8"))
        if not isinstance(rows, list) or not rows:
            raise RuntimeError(f"Unexpected payload in {fname}")
        tmp.replace(dest)
        print(f"[ok] {fname}: {len(rows)} items")


def cmd_snapshot(data_dir: Path) -> None:
    local_data = data_dir.parent / "external" / "CRMArena" / "local_data"
    for org, (db_file, schema_file, out_file) in SNAPSHOTS.items():
        src_db = local_data / db_file
        schema_path = data_dir / schema_file
        if not src_db.exists() or not schema_path.exists():
            print(f"[skip] {org}: missing {src_db} or {schema_path}")
            continue
        target = data_dir / out_file
        defs = json.loads(schema_path.read_text("utf-8"))
        counts = build_sqlite(target, defs, src_db)
        print(f"[ok] {org}: built {target} ({len(counts)} tables, {sum(counts.values())} rows)")


def main() -> None:
    if len(sys.argv) < 3:
        print("Usage: crm_sync.py <download|snapshot> <data/crm> [--force]")
        sys.exit(1)
    cmd = sys.argv[1]
    data_dir = Path(sys.argv[2])
    if cmd == "download":
        cmd_download(data_dir, "--force" in sys.argv)
    elif cmd == "snapshot":
        cmd_snapshot(data_dir)
    else:
        raise ValueError(f"Unknown subcommand: {cmd}")


if __name__ == "__main__":
    main()
