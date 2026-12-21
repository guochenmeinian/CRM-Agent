"""CRMArena-Pro environment bridge: exposes upstream ChatEnv / InteractiveChatEnv over JSONL RPC.

LangGraph drives the episode itself, while the system prompt, Salesforce org, simulated user and Evaluator
stay the official upstream objects. One process = one episode.

  -> {"id": 1, "method": "open",  "params": {<episode parameters>, "model": "..."}}
  <- {"id": 1, "result": {"messages", "rule", "schema", "max_turns", ...}}
  -> {"id": 2, "method": "step",  "params": {"action": {"name": "execute", "content": "SELECT ..."}}}
  <- {"id": 2, "result": {"observation", "reward", "done", "info", "current_user_turn"}}
  -> {"id": 3, "method": "close"}

stdout carries only RPC replies; upstream prints go to stderr.
"""
import contextlib
import json
import sys
import time
import traceback

from crm_common import Episode


def reply(**data):
    print(json.dumps(data, ensure_ascii=False, default=str), file=sys.__stdout__, flush=True)


class Bridge:
    def __init__(self):
        self.ep = None
        self.rows = False

    def open(self, params):
        if self.ep is not None:
            raise RuntimeError("episode already open")
        ep = Episode(params)
        query, metadata = ep.env.reset(task_index=ep.idx)
        # The pinned upstream ChatAgent builds the system prompt (schema, rules, task metadata) and the first user
        # message. LangGraph runs the loop; free chat gets the same prompt with empty task metadata.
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
        self.rows = bool(params.get("rows"))
        return dict(
            idx=ep.idx,
            task_type=ep.task["task"],
            gt_answer=ep.task.get("answer"),
            interactive=ep.interactive,
            agent_type=ep.agent_type,
            free=ep.free,
            max_turns=ep.max_turns,
            schema=ep.schema,
            messages=formatter.messages,
            rule=REACT_RULE_STRING,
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
        rows = None  # structured rows only when the extensions workspace asked for them
        if self.rows and action["name"] == "execute" and "observation_size" in info:
            import ast
            try:
                parsed = ast.literal_eval(obs)
                if isinstance(parsed, list) and all(isinstance(row, dict) for row in parsed):
                    rows = parsed
            except (ValueError, SyntaxError, RecursionError):
                pass
        return dict(
            rows=rows,
            observation=obs if rows is None else "",
            reward=reward,
            done=done,
            info=info,
            current_user_turn=self.ep.env.current_user_turn,
            ms=round((time.monotonic() - start) * 1000),
        )


def main():
    bridge = Bridge()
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
