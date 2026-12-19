"""Offline contract checks for official CRMArena-Pro single-turn and interactive execution."""
import os
from pathlib import Path
from unittest.mock import patch

import run_baseline

os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
from litellm import ModelResponse


def check(interactive: bool, org_type: str = "b2b") -> None:
    user_replies = iter(["Hi", "Please check the task.", "###STOP###"])
    expected_gt = "Authority" if org_type == "b2b" else None
    replies = iter([
        "<thought> Querying Lead record. </thought>\n<execute>SELECT Id FROM Lead LIMIT 1</execute>",
        "<thought> Submitting answer. </thought>\n<respond>Authority</respond>",
    ])
    events = []

    def completion(**kwargs):
        content = next(user_replies if kwargs["model"] == "gpt-4o-2024-08-06" else replies)
        response = ModelResponse(
            choices=[dict(message=dict(role="assistant", content=content))],
            usage=dict(prompt_tokens=20, completion_tokens=7),
        )
        response._hidden_params["response_cost"] = 0.0
        return response

    def capture(kind, **data):
        events.append((kind, data))

    with patch("simple_salesforce.Salesforce") as sf, patch("litellm.completion", completion), patch.object(
        run_baseline, "send", capture
    ):
        sf.return_value.query_all.return_value = {"records": [{"Id": "00QWt0000089AekMAE"}]}
        run_baseline.run(
            dict(
                dir=str(Path(os.getenv("CRM_DATA", "data/crm"))),
                org_type=org_type,
                interactive=interactive,
                eval_mode="aided",
                privacy_aware_prompt=False,
                idx=0,
                key="test",
                base="http://127.0.0.1:1",
                model="gpt-4o",
            )
        )
        sf.return_value.query_all.assert_called_once()
    kind, result = events[-1]
    assert kind == "finish" and not result["error"]
    assert result["answer"] == "Authority"
    if expected_gt:
        assert result["reward"] == 1
    assert len(result["calls"]) == 1 and result["calls"][0]["ok"]
    assert len(result["usage"]) == 2


if __name__ == "__main__":
    import sys

    check("--interactive" in sys.argv)
