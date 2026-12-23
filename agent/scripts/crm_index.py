#!/usr/bin/env python3
"""Build the agent's metadata from the live Salesforce orgs (read-only).

  <org>_catalog.json    objects and fields with type, filterability and relationships, and the dates the records cover

    python crm_index.py <data/crm>
"""
import contextlib
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from crm_common import clean_schema, ensure_sf_credentials

# Present in the orgs but missing from the published schema files.
EXTRA_FIELDS = {
    "OwnerId": "ID of the owner. References User object",
    "TotalPrice": "Total amount of the line",
}


def catalog(sf, schema):
    objects = []
    with ThreadPoolExecutor(6) as pool:
        descriptions = pool.map(lambda item: getattr(sf, item["object"]).describe(), schema)
    for item, described in zip(schema, descriptions):
        by_name = {f["name"].lower(): f for f in described["fields"]}  # the schema files differ in case
        fields = {}
        for name, description in {**item["fields"], **EXTRA_FIELDS}.items():
            f = by_name.get(name.lower())
            if f is None:
                continue
            name = f["name"]
            fields[name] = {"type": f["type"], "filterable": f["filterable"], "description": description}
            if f["referenceTo"]:
                fields[name].update(references=f["referenceTo"], relationship=f["relationshipName"])
        objects.append({"object": item["object"], "prefix": described["keyPrefix"], "searchable": described.get("searchable"), "fields": fields})
    return objects


def covered(connector):
    """First and last day with business records. The orgs are a fixed data set, so "last month" may lie outside it."""
    days = []
    for name, field in (("Case", "CreatedDate"), ("Lead", "CreatedDate"), ("Opportunity", "CreatedDate"), ("Order", "EffectiveDate")):
        rows, ok = connector.run_query(f"SELECT MIN({field}) from_day, MAX({field}) to_day FROM {name}")
        if not ok:
            raise RuntimeError(rows)
        days += [rows[0]["from_day"][:10], rows[0]["to_day"][:10]]
    return min(days), max(days)


def main(data: Path):
    upstream = data.parent / "external" / "CRMArena"
    sys.path.insert(0, str(upstream))
    for org in ("b2b", "b2c"):
        ensure_sf_credentials(upstream, org)
        with contextlib.redirect_stdout(sys.stderr):
            from crm_sandbox.env.connect_sandbox import SalesforceConnector
            connector = SalesforceConnector(org_type=org)
        schema = clean_schema(json.loads((data / f"{org}_schema.json").read_text("utf-8")))
        objects = catalog(connector.sf, schema)
        first, last = covered(connector)
        tmp = data / f"{org}_catalog.json.part"
        tmp.write_text(json.dumps(dict(first=first, last=last, objects=objects), ensure_ascii=False), "utf-8")
        tmp.replace(data / f"{org}_catalog.json")
        print(f"[ok] {org}: {len(objects)} objects, {sum(len(o['fields']) for o in objects)} fields, {first} to {last}")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
