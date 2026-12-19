#!/usr/bin/env python3
"""
Read-only SQLite RPC worker for browsing the official 27-table CRMArena-Pro B2B snapshot in the UI panel.
Supported ops:
  - ping : Check snapshot availability, table count, and total row count
  - apps : List 27 CRM tables grouped by domain module with row counts
  - page : Paginated read-only table inspection with optional substring filter
"""
from __future__ import annotations

import json
import re
import sqlite3
import sys
from pathlib import Path

MODULES: list[tuple[str, tuple[str, ...]]] = [
    ("sales_cpq", ("Opportunity", "OpportunityLineItem", "Quote", "QuoteLineItem", "Order", "OrderItem", "Contract", "Lead", "Product2", "ProductCategory", "ProductCategoryProduct", "Pricebook2", "PricebookEntry")),
    ("service_kb", ("Case", "CaseHistory__c", "Issue__c", "Knowledge__kav")),
    ("customers_org", ("Account", "Contact", "User", "Territory2", "UserTerritory2Association")),
    ("comms_activity", ("VoiceCallTranscript__c", "EmailMessage", "LiveChatTranscript", "Task", "Event")),
]


def quote_ident(name: str) -> str:
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise ValueError(f"Invalid identifier: {name}")
    return f'"{name}"'


def list_business_tables(conn: sqlite3.Connection) -> list[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'docs_fts%' AND name != '_meta' "
        "ORDER BY name"
    ).fetchall()
    return [r[0] for r in rows]


def open_ro(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    return conn


def handle_ping(base_db: Path) -> dict:
    if not base_db.exists():
        return {"ok": False, "tables": 0, "rows": 0}
    conn = open_ro(base_db)
    try:
        tables = list_business_tables(conn)
        total = sum(conn.execute(f"SELECT COUNT(*) FROM {quote_ident(t)}").fetchone()[0] for t in tables)
        return {"ok": True, "tables": len(tables), "rows": total}
    finally:
        conn.close()


def handle_apps(db_path: Path) -> list[dict]:
    if not db_path.exists():
        return []
    conn = open_ro(db_path)
    try:
        tables = set(list_business_tables(conn))
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {quote_ident(t)}").fetchone()[0] for t in tables}
        grouped: list[dict] = []
        seen: set[str] = set()
        for mod, names in MODULES:
            items = [{"table": f"{mod}.{t}", "rows": counts[t]} for t in names if t in tables]
            seen.update(t for t in names if t in tables)
            if items:
                grouped.append({"app": mod, "tables": items})
        rest = sorted(tables - seen)
        if rest:
            grouped.append({"app": "other", "tables": [{"table": f"other.{t}", "rows": counts[t]} for t in rest]})
        return grouped
    finally:
        conn.close()


def handle_page(db_path: Path, table_ref: str, offset: int, limit: int, q: str) -> dict:
    raw_table = table_ref.split(".", 1)[-1]
    conn = open_ro(db_path)
    try:
        tables = set(list_business_tables(conn))
        if raw_table not in tables:
            raise ValueError(f"Unknown table: {raw_table}")
        cols = [r[1] for r in conn.execute(f"PRAGMA table_info({quote_ident(raw_table)})")]
        where = ""
        params: list[object] = []
        if q:
            ors = [f"CAST({quote_ident(c)} AS TEXT) LIKE ?" for c in cols]
            where = " WHERE " + " OR ".join(ors)
            params = [f"%{q}%" for _ in cols]
        total = conn.execute(f"SELECT COUNT(*) FROM {quote_ident(raw_table)}{where}", params).fetchone()[0]
        rows = [
            dict(r)
            for r in conn.execute(
                f"SELECT * FROM {quote_ident(raw_table)}{where} LIMIT ? OFFSET ?",
                [*params, max(1, min(limit, 200)), max(0, offset)],
            )
        ]
        return {"table": table_ref, "columns": cols, "total": total, "offset": offset, "rows": rows}
    finally:
        conn.close()


def dispatch(req: dict) -> object:
    op = req.get("op")
    base_db = Path(req["base_db"])
    if op == "ping":
        return handle_ping(base_db)
    if op == "apps":
        return handle_apps(base_db)
    if op == "page":
        return handle_page(base_db, str(req.get("table", "")), int(req.get("offset", 0)), int(req.get("limit", 50)), str(req.get("q", "")))
    raise ValueError(f"Unknown op: {op}")


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            res = dispatch(req)
            out = {"id": req_id, "ok": True, "data": res}
        except Exception as e:
            out = {"id": req_id, "ok": False, "error": str(e)}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
