"""The agent's tools: the official CRMArena functions, SOQL / SOSL, and three sales measures per agent.

Official code (crm_sandbox.env.functions) runs unchanged. This module only adapts its interface:
  - data arguments accept the id of an earlier result (r1, r1.OwnerId), resolved before the call reaches Python
  - SOQL groups like [{OwnerId, total}] are accepted where a function wants {Id: number}
  - descriptions are corrected where they differ from what the function does
  - failed connections are retried
"""
import copy
import re
import time
from collections import defaultdict
from datetime import datetime

REF = "Id of an earlier result: r1, or r1.OwnerId for one field of its records."
NOTES = {
    "issue_soql_query": "Run a SOQL query on Salesforce. Returns the records, or groups with totals.",
    "issue_sosl_query": "Run a SOSL full-text search on Salesforce, e.g. FIND {budget AND timeline} IN ALL FIELDS RETURNING VoiceCallTranscript__c(Id, LeadId__c LIMIT 20).",
    "search_knowledge_articles": "Full-text search in the company's knowledge articles (policies, product guides, FAQs). Best matches first, with full text.",
    "search_products": "Full-text search in products. Returns product Ids.",
    "get_agent_handled_cases_by_period": "Number of cases each agent handled in a period: every assignment counts, first or by transfer. Returns {agent Id: count}.",
    "get_qualified_agent_ids_by_case_count": "Ids of agents who handled MORE than n_cases cases. Takes the result of get_agent_handled_cases_by_period.",
    "get_agent_transferred_cases_by_period": "Number of cases each agent transferred away in a period. Returns {agent Id: count}. Agents without a transfer are left out.",
    "get_non_transferred_case_ids": "Ids of cases that had exactly one owner in a period.",
    "get_cases": "Cases that match all given filters, by creation date. Returns OwnerId, CreatedDate, ClosedDate, AccountId and related Ids.",
    "get_livechat_transcript_by_case_id": "Live chat transcript of a support case. Takes a Case Id (500…). Calls with leads and on opportunities are in VoiceCallTranscript__c, read with SOQL.",
    "get_email_messages_by_case_id": "Emails of a support case. Takes a Case Id (500…).",
    "get_purchase_history": "Which of the given products an account bought on one day. Returns Product2Id. Get the candidates from search_products first.",
    "get_agents_with_max_cases": "Agents with the most cases in a list of cases.",
    "get_agents_with_min_cases": "Agents with the fewest cases in a list of cases. Agents without a case are not in the list.",
    "find_id_with_max_value": "Ids with the highest value in {Id: number}. Returns all of them if several tie.",
    "find_id_with_min_value": "Ids with the lowest value in {Id: number}. Returns all of them if several tie.",
    "calculate_average_handle_time": "Average minutes from creation to closing per agent. Cases that are still open are ignored. Returns {agent Id: minutes}.",
    "calculate_region_average_closure_times": "Average SECONDS from creation to closing per state. Takes the result of get_shipping_state. Open cases are ignored. Returns {state: seconds}.",
}
PARAMETER_NOTES = {
    ("get_qualified_agent_ids_by_case_count", "n_cases"): "Agents need strictly more cases than this. For 'at least 3', pass 2.",
    ("get_purchase_history", "purchase_date"): "Day of the purchase, YYYY-MM-DDT00:00:00Z.",
    ("search_knowledge_articles", "search_term"): "Words an article would use, e.g. volume discount.",
}


def _rows(connector, query):
    rows, ok = connector.run_query(query)
    if not ok:
        raise RuntimeError(rows)
    return rows


def _day(value):
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").date()


def get_agent_sales_amounts_by_period(start_date, end_date, sf_connector=None):
    amounts = defaultdict(float)
    for r in _rows(sf_connector, f"""SELECT Quantity, UnitPrice, Order.OwnerId FROM OrderItem
            WHERE Order.EffectiveDate >= {_day(start_date)} AND Order.EffectiveDate < {_day(end_date)}"""):
        amounts[r["Order"]["OwnerId"]] += r["Quantity"] * r["UnitPrice"]
    return {agent: round(v, 2) for agent, v in amounts.items()}


def get_agent_conversion_rates_by_period(start_date, end_date, sf_connector=None):
    end, leads = str(_day(end_date)), defaultdict(list)
    for r in _rows(sf_connector, f"""SELECT OwnerId, CreatedDate, ConvertedDate FROM Lead
            WHERE CreatedDate >= {start_date} AND CreatedDate < {end_date}"""):
        leads[r["OwnerId"]].append(bool(r.get("ConvertedDate")) and r["ConvertedDate"] < end)
    return {agent: round(100 * sum(v) / len(v), 4) for agent, v in leads.items()}


def get_agent_sales_cycles_by_period(start_date, end_date, sf_connector=None):
    days = defaultdict(list)
    for r in _rows(sf_connector, f"""SELECT OwnerId, CreatedDate, ContractID__r.CompanySignedDate FROM Opportunity
            WHERE ContractID__r.CompanySignedDate >= {_day(start_date)} AND ContractID__r.CompanySignedDate < {_day(end_date)}"""):
        contract = next(v for k, v in r.items() if k.lower() == "contractid__r")  # Salesforce returns ContractId__r
        signed, created = (datetime.fromisoformat(v[:19]) for v in (contract["CompanySignedDate"], r["CreatedDate"]))
        days[r["OwnerId"]].append((signed - created).total_seconds() / 86400)
    return {agent: round(sum(v) / len(v), 4) for agent, v in days.items()}


SALES_TOOLS = {
    get_agent_sales_amounts_by_period: "Sales amount (quantity × unit price) per agent, for orders with an effective date in the period. Returns {agent Id: amount}.",
    get_agent_conversion_rates_by_period: "Lead conversion rate per agent: of the leads created in the period, the percentage converted in the same period. Returns {agent Id: percent}.",
    get_agent_sales_cycles_by_period: "Average sales cycle per agent: days from creating an opportunity to the company signed date of its contract, for contracts signed in the period. Returns {agent Id: days}.",
}
for _tool, _description in SALES_TOOLS.items():
    _tool.__info__ = {"type": "function", "function": {"name": _tool.__name__, "description": _description, "parameters": {
        "type": "object",
        "properties": {
            "start_date": {"type": "string", "description": "First day, YYYY-MM-DDTHH:MM:SSZ."},
            "end_date": {"type": "string", "description": "End of the period, not included, YYYY-MM-DDTHH:MM:SSZ. For 'the past N months' this is today."},
        },
        "required": ["start_date", "end_date"],
    }}}


class Connector:
    """Upstream connector whose queries survive a dropped connection."""

    def __init__(self, inner):
        self.inner = inner

    def run_query(self, query):
        for attempt in range(1, 4):
            try:
                rows, ok = self.inner.run_query(query.strip())
                return (clean(rows) if ok else rows), ok
            except Exception as exc:  # upstream raises while parsing network errors
                if attempt == 3:
                    return f"Error: Salesforce request failed ({type(exc).__name__}). Try again", 0
                time.sleep(attempt)


def clean(value):
    """Plain records without Salesforce's own `attributes` entries."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if k != "attributes"}
    return [clean(v) for v in value] if isinstance(value, list) else value


def tools():
    from crm_sandbox.env import TOOLS_FULL
    found = {t.__info__["function"]["name"]: t for t in TOOLS_FULL if t.__name__ != "respond"}  # a plain message answers
    return {**found, **{t.__name__: t for t in SALES_TOOLS}}


def _text(description):
    return {"type": "string", "description": description}


def definitions():
    out = []
    for name, tool in tools().items():
        info = copy.deepcopy(tool.__info__)
        f = info["function"]
        f.pop("returns", None)
        f["description"] = NOTES.get(name, f["description"])
        properties = f["parameters"]["properties"]
        for key, p in properties.items():
            p["description"] = PARAMETER_NOTES.get((name, key), p.get("description", "").replace("., where each item should be", ". Items:"))
            if p["type"] == "object" or p["type"] == "array" and p["items"]["type"] == "object":
                properties[key] = _text(f"{REF} {p['description']}")
            elif p["type"] == "array":
                properties[key] = {"anyOf": [_text(REF), {"type": "array", "items": p["items"]}], "description": p["description"]}
        f["parameters"]["required"] = [k for k in f["parameters"]["required"] if k in properties] or list(properties)
        out.append(info)
    return out


def as_map(value):
    """[{OwnerId: a, total: 3}] → {a: 3}. Anything else stays as it is."""
    if not isinstance(value, list):
        return value
    out = {}
    for row in value:
        cells = list(row.values()) if isinstance(row, dict) else []
        keys = [v for v in cells if isinstance(v, str)]
        numbers = [v for v in cells if isinstance(v, (int, float)) and not isinstance(v, bool)]
        if len(keys) != 1 or len(numbers) != 1:
            return value
        out[keys[0]] = numbers[0]
    return out


def run(name, arguments, connector):
    tool = tools().get(name)
    if tool is None:
        return dict(error=f"Unknown tool {name}")
    arguments = dict(arguments)
    if name in ("calculate_average_handle_time", "calculate_region_average_closure_times") and isinstance(arguments.get("cases"), list):
        arguments["cases"] = [c for c in arguments["cases"] if not isinstance(c, dict) or c.get("ClosedDate")]
    if name in ("search_knowledge_articles", "search_products") and isinstance(arguments.get("search_term"), str):
        arguments["search_term"] = re.sub(r"([?&|!{}\[\]()^~*:\\\"'+\-])", r"\\\1", arguments["search_term"])
    for key, p in tool.__info__["function"]["parameters"]["properties"].items():
        if p["type"] == "object":
            arguments[key] = as_map(arguments.get(key))
    try:
        value = tool(**arguments, sf_connector=Connector(connector))
    except Exception as exc:
        return dict(error=f"{type(exc).__name__}: {exc}")
    if isinstance(value, str) and re.match(r"Error|[A-Z_]{5,}:", value):
        return dict(error=re.sub(r"\s+", " ", value.removeprefix("Error: ")))
    return dict(value=value)
