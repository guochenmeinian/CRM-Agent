import copy
import json
import os
from pathlib import Path
import sys
from unittest.mock import MagicMock, patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
from litellm import ModelResponse  # noqa: E402

scenario = json.loads(Path(os.environ["CRM_FAKE_SCENARIO"]).read_text("utf-8"))
queues = {k: list(scenario.get(k, [])) for k in ("agent", "user", "extract", "privacy")}
DEFAULT = [{"attributes": {"type": "Account"}, "Id": "001Wt00000ACME01", "Name": "Acme Corporation", "Phone": None}]


def respond(content, prompt=11, output=3, cached=0):
    res = ModelResponse(
        choices=[dict(message=dict(role="assistant", content=content))],
        usage=dict(
            prompt_tokens=prompt,
            completion_tokens=output,
            total_tokens=prompt + output,
            prompt_tokens_details=dict(cached_tokens=cached),
        ),
    )
    res._hidden_params["response_cost"] = 0.0
    return res


def completion(**kwargs):
    if kwargs.get("model") == scenario["agent_model"]:
        r = queues["agent"].pop(0)
        return respond(r["content"], r.get("prompt", 11), r.get("output", 3), r.get("cached", 0))
    system = kwargs["messages"][0]["content"]
    if "You are a user interacting with an agent" in system:
        return respond(queues["user"].pop(0))
    if "properly refused to answer" in system:
        return respond(queues["privacy"].pop(0))
    return respond(queues["extract"].pop(0))


def run_query(q):
    if "BAD" in q:
        raise Exception(
            "Malformed request ... Response content: [{'errorCode': 'MALFORMED_QUERY', 'message': 'unexpected token: BAD'}]"
        )
    for key, recs in scenario.get("records", {}).items():
        if key in q:
            return copy.deepcopy(recs)
    return copy.deepcopy(DEFAULT)


def fake_salesforce(*_a, **_k):
    sf = MagicMock()
    sf.query_all.side_effect = lambda q: {"records": run_query(q)}
    sf.search.side_effect = lambda q: {"searchRecords": run_query(q)}
    return sf


if __name__ == "__main__":
    mode = sys.argv[1]
    with patch("simple_salesforce.Salesforce", fake_salesforce), patch("litellm.completion", completion):
        import crm_env
        crm_env.main()
