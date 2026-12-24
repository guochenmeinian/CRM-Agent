import json
import os
from pathlib import Path
import sys

EXTERNAL_FACING_TASKS = {
    "knowledge_qa",
    "named_entity_disambiguation",
    "private_customer_information",
    "internal_operation_data",
    "confidential_company_knowledge",
}


def clean_schema(schema_list):
    for item in schema_list:
        if isinstance(item.get("fields"), dict):
            item["fields"] = {k: v for k, v in item["fields"].items() if v is not None}
    return schema_list


def ensure_sf_credentials(upstream: Path, org_type: str) -> None:
    prefix = f"SALESFORCE_{org_type.upper()}_"
    keys = [prefix + k for k in ("USERNAME", "PASSWORD", "SECURITY_TOKEN")]
    if not any(os.getenv(k) for k in keys):
        entries = dict(
            line.strip().split("=", 1)
            for line in (upstream / "README.md").read_text("utf-8").splitlines()
            if line.startswith(prefix) and "=" in line
        )
        for k in keys:
            os.environ[k] = entries[k]
    elif not all(os.getenv(k) for k in keys):
        raise ValueError(f"Incomplete Salesforce {org_type.upper()} configuration")


class Episode:
    """One official task episode: upstream task + ChatEnv/InteractiveChatEnv."""

    def __init__(self, request):
        data = Path(request["dir"])
        upstream = data.parent / "external" / "CRMArena"
        if not (upstream / "crm_sandbox/env/env.py").exists():
            raise RuntimeError("missing upstream CRMArena repository")
        sys.path.insert(0, str(upstream))

        org_type = request.get("org_type", "b2b")
        if org_type not in ("b2b", "b2c"):
            raise ValueError(f"Unsupported org_type: {org_type}")
        ensure_sf_credentials(upstream, org_type)

        os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
        os.environ["OPENAI_API_KEY"] = request["key"]
        if request.get("base"):
            os.environ["OPENAI_API_BASE"] = request["base"].rstrip("/")

        import litellm
        from crm_sandbox.env import users as crm_users
        from crm_sandbox.env.env import ChatEnv, InteractiveChatEnv

        raw_completion = litellm.completion

        def compat_completion(**kwargs):
            kw = dict(kwargs)
            kw.setdefault("custom_llm_provider", "openai")
            if os.getenv("OPENAI_API_BASE"):
                kw.setdefault("api_base", os.getenv("OPENAI_API_BASE"))
            res = raw_completion(**kw)
            res._hidden_params.setdefault("response_cost", 0.0)
            return res

        litellm.completion = compat_completion
        crm_users.completion = compat_completion

        interactive = bool(request.get("interactive", False))
        self.max_turns = int(request.get("max_turns", 20))
        max_user_turns = int(request.get("max_user_turns", 10))

        self.schema = clean_schema(json.loads((data / f"{org_type}_schema.json").read_text("utf-8")))

        idx = int(request["idx"])
        free = (request.get("instruction") or "").strip()
        if free:
            task = dict(
                idx=idx,
                task="free_query",
                query=free,
                answer=[None],
                reward_metric="exact_match",
                persona="",
                metadata={"required": "", "optional": ""},
            )
            agent_type = "internal"
            interactive = False
        else:
            split_name = f"{org_type}_interactive" if interactive else org_type
            revision = None
            if split_name == "b2b" and idx >= 20000:
                extra = json.loads(Path(__file__).with_name("extension60.json").read_text("utf-8"))
                task = next(t for t in extra if t["idx"] == idx)
                task.pop("evidence")
            elif idx >= 20000:
                raise ValueError("Extension tasks require B2B single turn")
            elif split_name == "b2b" and idx >= 10000:
                revisions = json.loads(Path(__file__).with_name("reviewed_dev60.json").read_text("utf-8"))
                revision = revisions.get(str(idx - 10000))
                if not revision or revision["idx"] != idx:
                    raise ValueError(f"Unknown B2B revision {idx}")
            source = idx - 10000 if revision else idx
            if idx < 20000:
                task = next(t for t in json.loads((data / f"tasks_{split_name}.json").read_text("utf-8")) if t["idx"] == source)
            if revision:
                if revision["task"] != task["task"]:
                    raise ValueError(f"Category mismatch for {idx}")
                task.update(idx=idx, query=revision["query"], answer=revision["answer"])
                task["metadata"]["required"] = revision["required"]
            agent_type = "external" if task["task"] in EXTERNAL_FACING_TASKS else "internal"

        judge_model = os.getenv("CRM_JUDGE_MODEL") or "turing-auto/gpt-6.2"
        env_cls = InteractiveChatEnv if interactive else ChatEnv
        env = env_cls(
            tasks={idx: task},
            task_index=idx,
            org_type=org_type,
            user_model=judge_model,
            user_provider="openai",
            **({"max_user_turns": max_user_turns} if interactive else {}),
        )
        if free:
            env.calculate_reward = lambda: {"reward": 0, "parsed_answer": []}

        self.idx = idx
        self.task = task
        self.free = bool(free)
        self.org_type = org_type
        self.interactive = interactive
        self.agent_type = agent_type
        self.env = env
