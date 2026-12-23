"""Report B2B invalid_config conflicts with per-product caps. Never change scores."""
import json
from pathlib import Path
import re
import sqlite3
import sys


def audit(data: Path):
    raw = data / "external/CRMArena/local_data/crmarenapro_b2b_data.db"
    tasks = json.loads((data / "crm/tasks_b2b.json").read_text())
    db = sqlite3.connect(raw.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        (article,) = db.execute(
            "SELECT FAQ_Answer__c FROM Knowledge__kav WHERE Title='Product Quantity Limits'"
        ).fetchall()
        limits = dict(re.findall(r"\*\*(.*?)\*\*[^\n]*?(\d+) units", article[0]))
        if len(limits) != 10:
            raise ValueError("Unexpected quantity policy format. Review the article before auditing.")
        checked = 0
        conflicts = {}
        for t in tasks:
            if t["task"] != "invalid_config" or t["answer"] != [None]:
                continue
            quote = re.search(r"Quote Id to be considered is:\s*(\w+)", t["metadata"]["required"])[1]
            rows = db.execute("""
                SELECT p.Name, SUM(CAST(l.Quantity AS REAL))
                FROM QuoteLineItem l LEFT JOIN Product2 p ON p.Id=l.Product2Id
                WHERE l.QuoteId=? GROUP BY l.Product2Id, p.Name
            """, (quote,)).fetchall()
            if not rows or any(name is None for name, _ in rows):
                raise ValueError(f"Incomplete product data for {quote}")
            checked += 1
            for name, qty in rows:
                if name in limits and qty > int(limits[name]):
                    conflicts.setdefault(t["idx"], []).append(f"{name} {qty:g} > {limits[name]}")
        print(f"B2B invalid_config, null labels checked: {checked}, potential conflicts: {len(conflicts)}")
        for idx, reasons in conflicts.items():
            print(f"b2b_{idx:04d}", ", ".join(reasons))
    finally:
        db.close()


if __name__ == "__main__":
    audit(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "data")
