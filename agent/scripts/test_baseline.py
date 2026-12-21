"""Offline contract checks for official CRMArena-Pro single-turn and interactive execution."""
import os
from pathlib import Path
from unittest.mock import patch

from crm_env import Bridge

os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
from litellm import ModelResponse


def check(interactive: bool, org_type: str = "b2b") -> None:
    user_replies = iter(["Hi", "Please check the task.", "###STOP###"])

    def completion(**kwargs):
        content = next(user_replies)
        response = ModelResponse(
            choices=[dict(message=dict(role="assistant", content=content))],
            usage=dict(prompt_tokens=20, completion_tokens=7),
        )
        response._hidden_params["response_cost"] = 0.0
        return response

    with patch.dict(os.environ, {"CRM_JUDGE_MODEL": "gpt-4o-2024-08-06"}), patch("simple_salesforce.Salesforce") as sf, patch("litellm.completion", completion):
        sf.return_value.query_all.return_value = {"records": [{"Id": "00QWt0000089AekMAE"}]}
        bridge = Bridge()
        opened = bridge.open(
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
        assert len(opened["schema"]) == 27
        result = bridge.step(dict(action=dict(name="execute", content="SELECT Id FROM Lead LIMIT 1")))
        assert result["rows"] is None and "00QWt0000089AekMAE" in result["observation"]
        assert "ConvertedContactId" in opened["messages"][0]["content"]
        sf.return_value.query_all.assert_called_once()
        final = bridge.step(dict(action=dict(name="respond", content="Authority")))
        assert final["done"] and final["reward"] == 1


if __name__ == "__main__":
    import sys

    check("--interactive" in sys.argv)
