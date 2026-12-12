"""
AppWorld 环境服务 + 一个只读接口 /oa/changes：这一题的世界从开始到现在改了哪些表、哪些行。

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
from appworld.collections.models import ModelCollection, ModelCollectionPair
from appworld.serve import environment as env

app = env.app
SKIP_FIELDS = {"record_hash"}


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
    for name in sorted(pair.changed_model_names(ignore=[])):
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


if __name__ == "__main__":
    port = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 9000
    env.run(port)
