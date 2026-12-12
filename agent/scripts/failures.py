"""列出一批评测里失败题的失败检查，并按失败类型汇总。

用法：
  python3 agent/scripts/failures.py <tag> [api]          # 从 agent 服务取这一批的运行记录
  python3 agent/scripts/failures.py <失败列表.md>          # 读已经存下来的列表（data/reports/eval/*_failures.md）

每条没过的检查会按两个维度归类，判分 SQL 从题库（data/gym/tasks/*.jsonl）里按题号和检查名找回来：
  结果  多了（actual > expected，重复写入）/ 查不到（actual = 0：漏做，或做了但某个字段不对）/ 少了（0 < actual < expected）/ 该清的没清（expected = 0）/ SQL 报错
  对象  SQL 查的表，例如 notification、incident、hr_case
"""
import collections
import json
import re
import sys
import urllib.request
from pathlib import Path

TASKS = Path(__file__).resolve().parents[2] / "data" / "gym" / "tasks"


def load_queries():
    out = {}
    for f in sorted(TASKS.glob("*.jsonl")):
        for line in f.read_text().splitlines():
            if not line.strip():
                continue
            t = json.loads(line)
            verifiers = t.get("verifiers") or []
            for v in json.loads(verifiers) if isinstance(verifiers, str) else verifiers:
                v = json.loads(v) if isinstance(v, str) else v
                cfg = v.get("validation_config") or {}
                cfg = json.loads(cfg) if isinstance(cfg, str) else cfg
                out[(t["task_id"], v.get("name"))] = cfg.get("query") or ""
    return out


def from_api(tag, api):
    def get(path):
        with urllib.request.urlopen(api + path) as r:
            return json.load(r)["data"]

    for run in get(f"/runs?tag={tag}&limit=500"):
        if run.get("passed"):
            continue
        r = get(f"/runs/{run['run_id']}")
        checks = r.get("checks") or []
        bad = [c for c in checks if not c.get("passed")]
        yield r.get("task_id"), len(checks) - len(bad), len(checks), r.get("error") or "", bad


HEAD = re.compile(r"^## (\S+)\s+\((\d+)/(\d+)\)\s*(.*)$")
ITEM = re.compile(r"^\s+- (.*): expected=(\S+) actual=(\S+)\s*(.*)$")


def from_md(path):
    task = None
    for line in Path(path).read_text().splitlines():
        if m := HEAD.match(line):
            if task:
                yield task
            task = [m[1], int(m[2]), int(m[3]), m[4].strip(), []]
        elif (m := ITEM.match(line)) and task:
            task[4].append({"name": m[1], "expected": json.loads(m[2]), "actual": json.loads(m[3]), "error": m[4].strip()})
    if task:
        yield task


def num(v):
    if isinstance(v, list) and len(v) == 1:
        v = v[0]
    if isinstance(v, dict) and len(v) == 1:
        v = next(iter(v.values()))
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def outcome(c):
    if c.get("error"):
        return "SQL 报错"
    e, a = num(c.get("expected")), num(c.get("actual"))
    if e is None or a is None:
        return "值不对"
    if e == 0:
        return "该清的没清"
    if a > e:
        return "多了"
    if a == 0:
        return "查不到"
    return "少了"


def table(query):
    m = re.search(r"\bfrom\s+([A-Za-z_][\w]*)", query or "", re.I)
    return m[1].lower() if m else "?"


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = sys.argv[1]
    rows = from_md(src) if Path(src).is_file() else from_api(src, sys.argv[2] if len(sys.argv) > 2 else "http://localhost:8000/api/v1")
    queries = load_queries()
    by_outcome, by_table, scores = collections.Counter(), collections.Counter(), collections.Counter()
    tasks = 0
    for task_id, ok, total, error, bad in rows:
        tasks += 1
        scores["全错 0/N" if ok == 0 else "差一条" if total - ok == 1 else "部分对"] += 1
        print(f"\n## {task_id}  ({ok}/{total})  {error}")
        for c in bad:
            kind, tbl = outcome(c), table(queries.get((task_id, c.get("name")), ""))
            by_outcome[kind] += 1
            by_table[tbl] += 1
            print(f"  - [{kind} · {tbl}] {c.get('name')}: expected={json.dumps(c.get('expected'), ensure_ascii=False)[:160]} "
                  f"actual={json.dumps(c.get('actual'), ensure_ascii=False)[:160]} {c.get('error') or ''}")

    checks = sum(by_outcome.values())
    print(f"\n# 汇总：失败题 {tasks}，没过的检查 {checks}")
    print("题目：" + "  ".join(f"{k} {v}" for k, v in scores.most_common()))
    print("结果：" + "  ".join(f"{k} {v}" for k, v in by_outcome.most_common()))
    print("对象：" + "  ".join(f"{k} {v}" for k, v in by_table.most_common(12)))


if __name__ == "__main__":
    main()
