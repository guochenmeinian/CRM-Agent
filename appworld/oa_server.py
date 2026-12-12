"""
AppWorld 环境服务 + 三个接口：
  /oa/changes  只读：这一题的世界从开始到现在改了哪些表、哪些行。
  /oa/task     对话用：把这一题 supervisor 库里的当前任务换成用户这一轮说的话，并清掉交卷状态。
               AppWorld 的 show_active_task / complete_task / task_completed 都读写这一行；对话借了一道题的世界，
               不换的话模型一查就会看到原题。判分的题不调它。
  /oa/submit   评测适配器：agent 不调 complete_task，而是在最后的回复里给出答案（<output>），由我们写进当前任务这一行。
               写法和官方 apis.supervisor.complete_task 一字不差（answer = json.dumps(answer)，status），
               官方判分只从这一行读答案（json.loads(Task.answer)），status 不影响分数，所以判分结果和模型自己交卷一样。

做法和官方判分（appworld.evaluator.evaluate_task）一模一样：开始状态是题目的 model_collection，
结束状态从 /evaluate 时保存到磁盘的库载入，用 ModelCollectionPair.changed_model_names / changed_records 比。
所以要在 /evaluate 之后、/close 之前调；不改库，不影响已经出来的分数。其余接口原样用官方的。
"""

import json
import os
import sys
from datetime import date, datetime
from typing import Any

from fastapi import Body, HTTPException

from appworld.apps.model_lib import get_db_home_path
from appworld.apps.supervisor import models as supervisor_models
from appworld.apps.supervisor.constants import NOT_GIVEN_ANSWER
from appworld.collections.models import ModelCollection, ModelCollectionPair
from appworld.serve import environment as env

app = env.app
SKIP_FIELDS = {"record_hash"}
# 当前任务那一行是对话用的状态，不是用户的数据，不列进改动
SKIP_MODELS = {"supervisor.Task"}


def _plain(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat(sep=" ") if isinstance(value, datetime) else value.isoformat()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return json.loads(json.dumps(value, default=str))


def _row(record: Any) -> dict[str, Any]:
    data = record.model_dump() if hasattr(record, "model_dump") else dict(record)
    return {k: _plain(v) for k, v in data.items() if k not in SKIP_FIELDS}


def _pair() -> ModelCollectionPair:
    world = env.world
    task = world.task
    end_in_memory = get_db_home_path(storage_type="memory", type="task_output", task_id=task.id)
    end = ModelCollection.load(
        to_db_home_path=end_in_memory,
        from_db_home_path=world.output_db_home_path_on_disk,
        load_apps=task.allowed_apps,
    )
    return ModelCollectionPair(
        start_db_home_path=task.model_collection.from_db_home_path,
        start_model_collection=task.model_collection,
        end_db_home_path=end_in_memory,
        end_model_collection=end,
    )


@app.post("/oa/changes")
async def changes(task_id: str = Body(...), limit: int = Body(30)) -> dict[str, Any]:
    env.maybe_raise_exception(task_id)
    if not os.path.isdir(env.world.output_db_home_path_on_disk):
        raise HTTPException(status_code=409, detail="call /evaluate first")
    pair = _pair()
    out = []
    for name in sorted(set(pair.changed_model_names(ignore=[])) - SKIP_MODELS):
        added, updated, removed = pair.changed_records(name)
        app_name, class_name = name.split(".")
        updates = []
        for record in updated[:limit]:
            before = pair.start[app_name][class_name].by_id(record.id)
            fields = sorted((pair.changed_field_names(name, record.id) or set()) - SKIP_FIELDS)
            updates.append({"id": record.id, "fields": fields,
                            "before": {f: _plain(getattr(before, f, None)) for f in fields},
                            "after": {f: _plain(getattr(record, f, None)) for f in fields}})
        out.append({
            "model": name,
            "counts": {"added": len(added), "updated": len(updated), "removed": len(removed)},
            "added": [_row(r) for r in added[:limit]],
            "updated": updates,
            "removed": [_row(r) for r in removed[:limit]],
        })
    return {"output": out}


@app.post("/oa/task")
async def set_task(task_id: str = Body(...), instruction: str = Body(...)) -> dict[str, Any]:
    env.maybe_raise_exception(task_id)
    if not instruction.strip():
        raise HTTPException(status_code=422, detail="instruction is empty")
    task = supervisor_models.Task.all()[0]
    task.instruction = instruction
    task.status = None
    task.answer = json.dumps(NOT_GIVEN_ANSWER)    # 和题目初始的值一样（complete_task 存的也是 json.dumps 过的）
    task.save()
    return {"output": task.to_dict(humanize=True)}


@app.post("/oa/submit")
async def submit(task_id: str = Body(...), answer: Any = Body(None), status: str = Body("success")) -> dict[str, Any]:
    env.maybe_raise_exception(task_id)
    if status not in ("success", "fail"):
        raise HTTPException(status_code=422, detail="status must be success or fail")
    task = supervisor_models.Task.all()[0]
    task.answer = json.dumps(answer)
    task.status = status
    task.save()
    return {"output": task.to_dict(humanize=True)}


if __name__ == "__main__":
    port = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 9000
    env.run(port)
