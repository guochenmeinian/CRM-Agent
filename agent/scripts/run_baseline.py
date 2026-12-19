"""Official Salesforce CRMArena-Pro baseline runner (mirrors upstream run_tasks.py). stdout is reserved for JSONL."""
import contextlib
import json
import os
from pathlib import Path
import sys
import time

EXTERNAL_FACING_TASKS = {
    "knowledge_qa",
    "named_entity_disambiguation",
    "private_customer_information",
    "internal_operation_data",
    "confidential_company_knowledge",
}


def send(kind, **data):
    print(json.dumps(dict(type=kind, **data), ensure_ascii=False), file=sys.__stdout__, flush=True)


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


def run(request):
    data = Path(request["dir"])
    upstream = data.parent / "external" / "CRMArena"
    if not (upstream / "crm_sandbox/agents/chat_agent.py").exists():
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
    from crm_sandbox.agents import chat_agent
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
    eval_mode = request.get("eval_mode", "aided")
    privacy_aware_prompt = bool(request.get("privacy_aware_prompt", False))
    max_turns = int(request.get("max_turns", 20))
    max_user_turns = int(request.get("max_user_turns", 10))

    schema_file = f"{org_type}_schema.json"
    schema = clean_schema(json.loads((data / schema_file).read_text("utf-8")))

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
        tasks_file = data / f"tasks_{split_name}.json"
        task = next(t for t in json.loads(tasks_file.read_text("utf-8")) if t["idx"] == idx)
        agent_type = "external" if task["task"] in EXTERNAL_FACING_TASKS else "internal"

    judge_model = os.getenv("CRM_JUDGE_MODEL") or "gpt-4o-2024-08-06"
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

    agent = chat_agent.ChatAgent(
        model=request["model"],
        schema_obj=schema,
        eval_mode=eval_mode,
        max_turns=max_turns,
        strategy="react",
        provider="openai",
        interactive=interactive,
        agent_type=agent_type,
        privacy_aware_prompt=privacy_aware_prompt,
    )

    if free and request.get("history"):
        original_reset = agent.reset

        def reset_with_history(args):
            original_reset(args)
            agent.messages[-1:-1] = request["history"][-14:]

        agent.reset = reset_with_history

    def generate(**kwargs):
        turn = len(agent.usage["prompt_tokens"]) + 1
        send("step_start", step=turn)
        res = compat_completion(**kwargs)
        send("text", step=turn, delta=res.choices[0].message.content or "")
        send("step_end", step=turn, usage=None)
        return res

    chat_agent.completion = generate

    step = env.step
    calls = []

    def observed(action):
        if action["name"] != "execute":
            return step(action)
        turn = len(agent.usage["prompt_tokens"])
        seq = len(calls) + 1
        q = action["content"]
        kind = "SOSL" if q.lstrip().upper().startswith("FIND") else "SOQL"
        args = {"query": q, "kind": kind, "org_type": org_type}
        send("tool_start", seq=seq, tool=kind, args=args, turn=turn, ms=0)
        start = time.monotonic()
        result = step(action)
        obs, _, _, info = result
        ms = round((time.monotonic() - start) * 1000)
        ok = info.get("end_reason", {}).get("source") != "agent"
        calls.append(dict(seq=seq, turn=turn, tool=kind, args=args, ok=ok, ms=ms, result=obs[:24000]))
        send("tool_end", seq=seq, tool=kind, turn=turn, ms=ms, ok=ok, preview=obs[:800])
        return result

    env.step = observed
    reward = agent.act(env, index=idx)
    end_reason = agent.info.get("end_reason", {})
    submitted = end_reason.get("message") == "Submit action" and bool(env.actions) and env.actions[-1]["name"] == "respond"
    usage = [
        dict(prompt=p, output=o, cache_read=0)
        for p, o in zip(agent.usage["prompt_tokens"], agent.usage["completion_tokens"])
    ]
    send(
        "finish",
        task_id=idx,
        task_type=task["task"],
        gt_answer=task.get("answer"),
        parsed_answer=end_reason.get("parsed_answer"),
        answer=env.actions[-1]["content"] if submitted else "",
        reward=reward,
        error="" if submitted else end_reason.get("message", "No final answer"),
        agent_info=agent.info,
        calls=calls,
        usage=usage,
        prompt=agent.sys_prompt,
        traj=agent.get_messages(),
    )


if __name__ == "__main__":
    try:
        with contextlib.redirect_stdout(sys.stderr):
            run(json.load(sys.stdin))
    except Exception as exc:
        send("failure", reason=type(exc).__name__, status=getattr(exc, "status_code", None))
        sys.exit(1)
