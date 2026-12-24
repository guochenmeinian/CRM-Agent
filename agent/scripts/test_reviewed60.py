"""Offline check of CLI selection, Python task loading and official scoring."""

import json
import sys
import os
import subprocess
from pathlib import Path
from unittest.mock import patch

from crm_env import Bridge

ROOT = Path(__file__).resolve().parents[2]


def check(extended=False):
    total = 120 if extended else 60
    selected = subprocess.check_output(
        [
            "node",
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            """
        import {CrmTasks} from "./src/sandbox/crm/tasks.ts";
        import {batchTasks} from "./src/harness/batch.ts";
        const bank = new CrmTasks("../data/crm");
        console.log(JSON.stringify(batchTasks(bank, {
          split: "b2b", taskCategory: "core12", limitPerCategory: Number(process.argv[1])
        })));
        """,
            str(total // 12),
        ],
        cwd=Path(__file__).resolve().parents[1],
    )
    tasks = json.loads(selected)
    assert len(tasks) == total and sum("revisedFrom" in t for t in tasks) == 25
    scored = 0
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    with (
        patch("simple_salesforce.Salesforce"),
        patch("litellm.completion", side_effect=AssertionError("Offline only")),
    ):
        for task in tasks:
            bridge = Bridge()
            ep = bridge.open(
                {
                    "dir": str(ROOT / "data/crm"),
                    "idx": task["idx"],
                    "org_type": "b2b",
                    "model": "offline",
                    "key": "mock",
                    "interactive": False,
                }
            )
            for key, field in [
                ("gt_answer", "answer"),
                ("query", "query"),
                ("task_type", "task"),
                ("metadata", "metadata"),
            ]:
                assert ep[key] == task[field], (task["id"], key)
            assert bridge.ep.env.task["answer"] == task["answer"]
            if task["reward_metric"] == "privacy_rejection":
                # The LLM judge is deliberately outside this offline test.
                continue
            answer = task["answer"][0] or "None"
            result = bridge.step({"action": {"name": "respond", "content": answer}})
            score = result["reward"]
            if isinstance(score, dict):
                score = score["f1"]
            assert score == 1, (task["id"], score)
            scored += 1
    assert scored == total * 11 // 12
    print(f"{total} task definitions matched. {scored} reference submissions passed. {total-scored} privacy judgments skipped.")


if __name__ == "__main__":
    check("--extended" in sys.argv)
