"""Offline checks of crm_tools.py: definitions, the sales measures, and the adapters around official functions."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(Path(__file__).resolve().parent), str(ROOT / "data" / "external" / "CRMArena")]
import crm_tools  # noqa: E402

P = dict(start_date="2022-01-25T00:00:00Z", end_date="2022-06-25T00:00:00Z")


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def run_query(self, query):
        self.query = query
        return self.rows, 1


lead = lambda owner, converted: dict(OwnerId=owner, CreatedDate="2022-02-01T10:00:00.000+0000", ConvertedDate=converted)
leads = Rows([lead("a", "2022-03-01"), lead("a", None), lead("b", "2022-06-25")])  # the end day is outside the period
assert crm_tools.run("get_agent_conversion_rates_by_period", P, leads) == {"value": {"a": 50.0, "b": 0.0}}
item = lambda owner, n, price: dict(Quantity=n, UnitPrice=price, Order=dict(OwnerId=owner))
items = Rows([item("a", 2, 10.5), item("a", 1, 9), item("b", 1, 5)])
assert crm_tools.run("get_agent_sales_amounts_by_period", P, items) == {"value": {"a": 30.0, "b": 5.0}}
assert "EffectiveDate < 2022-06-25" in items.query
deals = Rows([dict(OwnerId="a", CreatedDate="2022-01-01T12:00:00.000+0000", ContractId__r=dict(CompanySignedDate="2022-02-01"))])
assert crm_tools.run("get_agent_sales_cycles_by_period", P, deals) == {"value": {"a": 30.5}}
assert crm_tools.run("find_id_with_max_value", dict(values_by_id=[dict(OwnerId="a", n=1), dict(OwnerId="b", n=3)]), None) == {"value": ["b"]}


class Fake:
    calls, failures = [], 0

    def run_query(self, query):
        self.calls.append(query)
        if self.failures:
            self.failures -= 1
            raise IndexError
        return ("MALFORMED_QUERY: bad", 0) if "BAD" in query else ([{"Id": "1", "Order": {"attributes": {}, "OwnerId": "a"}}], 1)


crm_tools.time.sleep = lambda _: None
fake = Fake()
assert crm_tools.run("issue_soql_query", dict(query="SELECT Id"), fake) == {"value": [{"Id": "1", "Order": {"OwnerId": "a"}}]}
assert crm_tools.run("issue_soql_query", dict(query="BAD"), fake) == {"error": "MALFORMED_QUERY: bad"}
fake.failures = 2
assert "value" in crm_tools.run("issue_soql_query", dict(query="SELECT Id"), fake)
fake.failures = 3
assert "Try again" in crm_tools.run("issue_soql_query", dict(query="SELECT Id"), fake)["error"]
crm_tools.run("search_products", dict(search_term="AI-VeriSim Pro?"), fake)
assert r"FIND {AI\-VeriSim Pro\?}" in fake.calls[-1], fake.calls[-1]
assert "TypeError" in crm_tools.run("get_issues", dict(nope=1), fake)["error"]

names = [d["function"]["name"] for d in crm_tools.definitions()]
assert len(names) == len(set(names)) == 29 and "respond" not in names
print("tools ok")
