"""CRMArena-Pro environment bridge: exposes upstream ChatEnv / InteractiveChatEnv over JSONL RPC.

LangGraph drives the episode itself, while the system prompt, Salesforce org, simulated user and Evaluator
stay the official upstream objects. One process = one episode.

  -> {"id": 1, "method": "open",  "params": {<episode parameters>, "model": "..."}}
  <- {"id": 1, "result": {"query", "metadata", "schema", "upstream": {"messages", "rule"}, ...}}
  -> {"id": 2, "method": "step",  "params": {"action": {"name": "execute", "content": "SELECT ..."}}}
  <- {"id": 2, "result": {"observation", "reward", "done", "info", "current_user_turn"}}
  -> {"id": 3, "method": "tool", "params": {"name": "get_cases", "arguments": {...}}}    # calls may overlap
  <- {"id": 3, "result": {"value": ...}} or {"id": 3, "result": {"error": "..."}}
  -> {"id": 4, "method": "close"}

stdout carries only RPC replies; upstream prints go to stderr.
"""
import contextlib
import json
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

import crm_tools
from crm_common import Episode


write_lock = threading.Lock()


def retry(call, attempts=3):
    """Salesforce connections drop now and then. Everything retried here only reads."""
    from requests.exceptions import ConnectionError, Timeout
    for attempt in range(1, attempts + 1):
        try:
            return call()
        except (ConnectionError, Timeout):
            if attempt == attempts:
                raise
            time.sleep(attempt)


def reply(**data):
    line = json.dumps(data, ensure_ascii=False, default=str)
    with write_lock:
        print(line, file=sys.__stdout__, flush=True)


class Bridge:
    def __init__(self):
        self.ep = None

    def open(self, params):
        if self.ep is not None:
            raise RuntimeError("episode already open")
        ep = retry(lambda: Episode(params))
        query, metadata = ep.env.reset(task_index=ep.idx)
        # The agent renders its prompt from agent/prompts/*.md. The pinned upstream ChatAgent renders the same episode
        # here as the reference the runner checks against. Free chat gets the same prompt with empty task metadata.
        from crm_sandbox.agents.chat_agent import ChatAgent
        from crm_sandbox.agents.prompts import REACT_RULE_STRING
        formatter = ChatAgent(
            model=params["model"], schema_obj=ep.schema,
            eval_mode=params.get("eval_mode", "aided"), max_turns=ep.max_turns,
            strategy="react", provider="openai", interactive=ep.interactive,
            agent_type=ep.agent_type, privacy_aware_prompt=bool(params.get("privacy_aware_prompt")),
        )
        formatter.reset({"query": query, "metadata": metadata})
        self.ep = ep
        return dict(
            idx=ep.idx,
            task_type=ep.task["task"],
            gt_answer=ep.task.get("answer"),
            interactive=ep.interactive,
            agent_type=ep.agent_type,
            free=ep.free,
            max_turns=ep.max_turns,
            schema=ep.schema,
            query=query,
            metadata=metadata,
            tools=crm_tools.definitions(),
            upstream=dict(messages=formatter.messages, rule=REACT_RULE_STRING),
        )

    def step(self, params):
        if self.ep is None:
            raise RuntimeError("episode not open")
        action = params["action"]
        if action.get("name") not in ("execute", "respond"):
            raise ValueError(f"unsupported action: {action.get('name')}")
        start = time.monotonic()
        obs, reward, done, info = self.ep.env.step({"name": action["name"], "content": action["content"]})
        info = {k: v for k, v in info.items() if k != "agent_actions"}
        return dict(
            observation=obs,
            reward=reward,
            done=done,
            info=info,
            current_user_turn=self.ep.env.current_user_turn,
            ms=round((time.monotonic() - start) * 1000),
        )

    def tool(self, name, arguments):
        """Recorded as an action so the official judge sees the full trajectory."""
        self.ep.env.actions.append({"name": name, "content": f"{name}({json.dumps(arguments, ensure_ascii=False)[:2000]})"})
        return crm_tools.run(name, arguments, self.ep.env.sf_connector)


def answer_tool(bridge, msg):
    try:
        reply(id=msg["id"], result=bridge.tool(msg["params"]["name"], msg["params"]["arguments"]))
    except Exception as exc:
        reply(id=msg["id"], error=dict(reason=type(exc).__name__, message=str(exc)[:2000]))


def main():
    bridge = Bridge()
    pool = ThreadPoolExecutor(4)
    for line in sys.stdin:
        if not line.strip():
            continue
        msg = {}
        try:
            msg = json.loads(line)
            method = msg.get("method")
            if method == "close":
                reply(id=msg.get("id"), result=None)
                return
            if method == "tool":
                pool.submit(answer_tool, bridge, msg)
                continue
            if method not in ("open", "step"):
                raise ValueError(f"unknown method: {method}")
            with contextlib.redirect_stdout(sys.stderr):
                result = getattr(bridge, method)(msg.get("params") or {})
            reply(id=msg.get("id"), result=result)
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            reply(
                id=msg.get("id"),
                error=dict(reason=type(exc).__name__, message=str(exc)[:2000], status=getattr(exc, "status_code", None)),
            )


if __name__ == "__main__":
    main()
