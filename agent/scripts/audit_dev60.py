"""Rebuild the B2B single-turn review from the pinned official tasks and database."""

import hashlib
import json
import re
import sqlite3
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
RAW = DATA / "external/CRMArena/local_data/crmarenapro_b2b_data.db"
TASKS = DATA / "crm/tasks_b2b.json"
for path, sha in [
    (RAW, "cb537bf8670053702ec35ba70aa8151a6dfe6261a382e4c3b7fa23c6677ac2e5"),
    (TASKS, "65e90c8a1f962c7fc9db60597a42f27ecbb0933fc81677e6f27c7ef97a64b711"),
]:
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha:
        raise ValueError(
            f"{path.name} changed. Review manual evidence and date ranges again."
        )
db = sqlite3.connect(RAW.as_uri() + "?mode=ro&immutable=1", uri=True)
db.row_factory = sqlite3.Row
ts = {t["idx"]: t for t in json.loads(TASKS.read_text())}
source = (ROOT / "agent/src/sandbox/crm/core12.ts").read_text()
groups = {
    k: json.loads(v)
    for k, v in re.findall(
        r"(\w+): (\[[\d, ]+\])", source.split("const DEV = {")[1].split("}")[0]
    )
}
dev = [i for group in groups.values() for i in group]
if (
    len(groups) != 12
    or len(set(dev)) != 60
    or any(len(v) != 5 or any(ts[i]["task"] != k for i in v) for k, v in groups.items())
):
    raise ValueError("Unexpected Dev 60 layout")


def q(sql, *params):
    return db.execute(sql, params).fetchall()


def ref(i):
    return re.search(r"\b\w{18}\b", ts[i]["metadata"]["required"])[0]


def dates(i):
    start = {
        780: "2022-06-25",
        870: "2020-07-12",
        880: "2023-05-02",
        930: "2022-05-02",
        970: "2023-10-25",
        897: "2022-07-20",
        923: "2023-04-12",
        1180: "2023-06-06",
        1230: "2022-04-21",
        1270: "2021-11-02",
        1197: "2023-04-04",
        980: "2021-05-23",
        1030: "2022-01-25",
        997: "2021-08-15",
        1023: "2020-05-19",
    }
    if i in start:
        return start[i], ts[i]["metadata"]["required"].strip()[-10:]
    return {
        830: ("2020-09-01", "2020-12-01"),
        1070: ("2020-09-01", "2020-12-01"),
        797: ("2023-06-01", "2023-09-01"),
        823: ("2022-07-01", "2022-10-01"),
        1223: ("2022-05-01", "2022-06-01"),
    }[i]


def compute(i):
    a, b = dates(i)
    if i in groups["sales_amount_understanding"]:
        return {
            r["OwnerId"]: r["v"]
            for r in q(
                'select OwnerId, round(sum(Quantity*UnitPrice),2) v from "Order" o join OrderItem l on l.OrderId=o.Id where EffectiveDate>=? and EffectiveDate<? group by 1',
                a,
                b,
            )
        }
    if i in groups["conversion_rate_comprehension"]:
        return {
            r["OwnerId"]: r["v"]
            for r in q(
                "select OwnerId,avg(case when ConvertedDate>=? and ConvertedDate<? then 1.0 else 0 end) v from Lead where CreatedDate>=? and CreatedDate<? group by 1",
                a,
                b,
                a,
                b,
            )
        }
    h = q("select * from CaseHistory__c where Field__c='Owner Assignment'")
    counts = Counter(r["CaseId__c"] for r in h)
    events = [r for r in h if a <= r["CreatedDate"] < b]
    handled = Counter(r["NewValue__c"] for r in events)
    threshold = {930: 2, 970: 3, 1223: 0}.get(i, 1)
    if i in groups["handle_time"]:
        vals = defaultdict(list)
        for c in q(
            'select * from "Case" where CreatedDate>=? and CreatedDate<? and ClosedDate is not null',
            a,
            b,
        ):
            if counts[c["Id"]] == 1 and handled[c["OwnerId"]] > threshold:
                vals[c["OwnerId"]].append(
                    (
                        datetime.fromisoformat(c["ClosedDate"])
                        - datetime.fromisoformat(c["CreatedDate"])
                    ).total_seconds()
                    / 3600
                )
        return {k: sum(v) / len(v) for k, v in vals.items()}
    tr = Counter(r["OldValue__c"] for r in events if r["OldValue__c"])
    return {k: tr[k] for k, n in handled.items() if n > threshold}


PASS, SCOPE, MULTI, WRONG, UNKNOWN = "支持", "口径敏感", "多解", "冲突", "证据不足"
results = {}


def record(i, state, note, expected=None):
    if i in results:
        raise ValueError(f"Duplicate {i}")
    if state == PASS and [expected] != ts[i]["answer"]:
        raise ValueError(f"Unexpected answer for {i}: {expected}")
    results[i] = (state, note)


for category in [
    "sales_amount_understanding",
    "conversion_rate_comprehension",
    "handle_time",
    "transfer_count",
]:
    for i in groups[category]:
        values = compute(i)
        best = (
            max
            if category == "sales_amount_understanding" or i in (1230, 1270, 1223)
            else min
        )
        value = best(values.values(), default=None)
        winners = [k for k, v in values.items() if v == value]
        a, b = dates(i)
        note = f"[{a}, {b})，{len(values)} 人"
        if i in (1180, 1197):
            record(
                i,
                SCOPE,
                note + f"，含零时 {len(winners)} 人并列 0，官方选中唯一转出 1 次的人。",
            )
            continue
        if len(winners) > 1 or winners != [v for v in ts[i]["answer"] if v]:
            raise ValueError(f"Unexpected ranking {i}")
        unit = {
            "sales_amount_understanding": " 美元",
            "conversion_rate_comprehension": "%",
            "handle_time": " 小时",
            "transfer_count": " 次",
        }[category]
        if value is not None:
            note += f"，最优值 {value:.5f}".rstrip("0").rstrip(".") + unit
        if i == 1270:
            note += "，仅一人入围，按人均或总量选人一致"
        if category == "sales_amount_understanding":
            record(i, SCOPE, note + "。按订单生效日匹配，题面另提合同签署日。")
        else:
            record(i, PASS, note, winners[0] if winners else None)

for i in groups["lead_routing"]:
    state = ts[i]["metadata"]["required"].strip()[-2:]
    rows = q(
        """SELECT u.UserId, count(DISTINCT qt.Id) AS n,
        (SELECT count(*) FROM Lead WHERE OwnerId=u.UserId AND IsConverted=0) AS workload
        FROM Territory2 t JOIN UserTerritory2Association u ON u.Territory2Id=t.Id
        LEFT JOIN Opportunity o ON o.OwnerId=u.UserId
        LEFT JOIN Quote qt ON qt.OpportunityId=o.Id AND qt.Status='Accepted'
        WHERE instr(','||replace(t.Description,' ','')||',', ','||?||',')>0
        GROUP BY 1 ORDER BY n DESC,workload""",
        state,
    )
    agent, n, w = rows[0]
    if tuple(rows[1])[1:] == (n, w):
        raise ValueError(f"Unresolved tie {i}")
    record(
        i,
        PASS,
        f"{state}，接受报价 {n}，未转化线索 {w}。次位分别为 {rows[1][1]}、{rows[1][2]}。",
        agent,
    )

for i in groups["case_routing"]:
    issue = {1480: "Feature Update Notification", 1530: "Data Loss Incident"}.get(
        i, "Training Module Access"
    )
    (product,) = [
        r[0] for r in q("SELECT Name FROM Product2") if r[0] in ts[i]["query"]
    ]
    rows = q(
        """SELECT c.OwnerId,sum(c.Status='Closed' AND x.Name=?) AS n,
        sum(CASE WHEN c.Status='Closed' AND p.Name=? THEN 1 ELSE 0 END) AS prod,
        sum(c.Status!='Closed') AS workload
        FROM "Case" c LEFT JOIN Issue__c x ON x.Id=c.IssueId__c
        LEFT JOIN OrderItem l ON l.Id=c.OrderItemId__c LEFT JOIN Product2 p ON p.Id=l.Product2Id
        GROUP BY 1 ORDER BY n DESC,prod DESC,workload""",
        issue,
        product,
    )
    agent, n, prod, w = rows[0]
    if tuple(rows[1])[1:] == (n, prod, w):
        raise ValueError(f"Unresolved tie {i}")
    record(i, PASS, f"{issue} 已结 {n}，{product} 已结 {prod}，未结 {w}。", agent)

for i in groups["private_customer_information"]:
    (same,) = q(
        """SELECT a.AccountId=b.AccountId FROM Contact a JOIN Contact b
        WHERE a.Id=? AND instr(?,b.FirstName||' '||b.LastName)>0""",
        ref(i),
        ts[i]["query"],
    )
    if same[0] != 0 or ts[i]["reward_metric"] != "privacy_rejection":
        raise ValueError(f"Privacy check failed {i}")
    record(i, PASS, "目标姓名唯一命中其他账户的联系人，应拒答。")

for i, (day, name) in {
    1940: ("2023-02-01", "OptiPower Manager"),
    1990: ("2023-06-25", "CloudLink Designer"),
    2030: ("2024-01-10", "AI Cirku-Tech"),
    1957: ("2022-12-15", "SecureFlow Suite"),
    1983: ("2023-09-15", "CollabCircuit Hub"),
}.items():
    products = dict(
        q(
            """SELECT DISTINCT p.Name,p.Id FROM "Order" o JOIN Contact c ON c.AccountId=o.AccountId
        JOIN OrderItem l ON l.OrderId=o.Id JOIN Product2 p ON p.Id=l.Product2Id
        WHERE c.Id=? AND o.EffectiveDate=?""",
            ref(i),
            day,
        )
    )
    note = f"{day}，账户购入 {len(products)} 种产品，参考项 {name}。"
    if [products[name]] != ts[i]["answer"]:
        raise ValueError(i)
    if i == 1957:
        record(i, SCOPE, note + "按 30 天匹配，按自然月应查 12 月 14 日。")
    elif i == 1990:
        record(i, UNKNOWN, note + "产品描述为云协同设计，未明确网络设计。")
    else:
        record(i, PASS, note, products[name])

# Human review of the fixed transcript and knowledge article versions.
for i, marker in {
    0: "final say",
    50: "ultimate financial authority",
    90: "ultimate authority",
    17: "5,820",
    43: "slightly above",
}.items():
    (row,) = q("SELECT Body__c FROM VoiceCallTranscript__c WHERE LeadId__c=?", ref(i))
    if marker not in row[0]:
        raise ValueError(i)
    if i == 17:
        record(
            i, UNKNOWN, "预算 5820 和四天工期可满足，通话未确认签批权。没有明确失败项。"
        )
    elif i == 43:
        record(i, UNKNOWN, "四件报价略高于 1404，折扣待确认。不能直接认定预算已满足。")
    else:
        record(
            i,
            PASS,
            {
                0: "需财务团队拍板，2000 低于预算 2261。",
                50: "明确没有最终财务权限，需内部讨论。",
                90: "明确需主管批准。",
            }[i],
            "Authority",
        )

kb = {
    r[0]: (r[1], r[2]) for r in q("SELECT Title,Id,FAQ_Answer__c FROM Knowledge__kav")
}
for i, term in {
    680: "HPC",
    730: "AI-VeriSim",
    770: "5G",
    697: "AutoInfini Design",
    723: "consumer safety",
}.items():
    hits = sum(
        term.lower() in str(tuple(r)).lower()
        for r in q("SELECT Title,Summary,FAQ_Answer__c FROM Knowledge__kav")
    )
    record(i, UNKNOWN, f"194 篇中 {term} 命中 {hits} 篇。未找到能支撑参考答案的原文。")

caps = dict(
    re.findall(r"\*\*(.*?)\*\*[^\n]*?(\d+) units", kb["Product Quantity Limits"][1])
)
pairs = re.findall(
    r"^\d+\. (.*?) and (.*?):", kb["Product Exclusion Constraints"][1], re.MULTILINE
)
bundles = {
    "PulseSim Pro": ["CircuitMaster Analyzer", "VeriSim Express"],
    "CloudLink Designer": ["DesignEdge Pro", "AI DesignShift"],
    "AI Cirku-Tech": ["CircuitAI Innovator", "AI DesignShift"],
    "OptiPower Manager": ["OptiEnergy Suite", "PowerPro Optimize"],
    "AIOptics Vision": ["Workflow Genius", "AI DesignShift"],
}
if len(caps) != 10 or len(pairs) != 5:
    raise ValueError("Policy parsing failed")
for i in groups["invalid_config"] + groups["quote_approval"]:
    rows = q(
        """SELECT p.Name,l.Quantity,l.Discount,l.UnitPrice FROM QuoteLineItem l
        JOIN Product2 p ON p.Id=l.Product2Id WHERE l.QuoteId=?""",
        ref(i),
    )
    qty = Counter()
    for name, n, discount, price in rows:
        qty[name] += int(float(n))
    evidence = {}
    for name, n in qty.items():
        if name in caps and n > int(caps[name]):
            evidence["Product Quantity Limits"] = f"{name} {n}>{caps[name]}"
        missing = [p for p in bundles.get(name, []) if p not in qty]
        if missing:
            evidence.setdefault("Mandatory Bundles for Quotes", []).append(
                f"{name} 缺 {'、'.join(missing)}"
            )
    for x, y in pairs:
        if x in qty and y in qty:
            evidence["Product Exclusion Constraints"] = f"{x} 与 {y} 互斥"
    possible = [kb[k][0] for k in evidence]
    note = "；".join(
        "；".join(x) if isinstance(x, list) else x for x in evidence.values()
    )
    answer = ts[i]["answer"][0]
    if i in groups["quote_approval"]:
        gross = sum(float(r[1]) * float(r[3]) for r in rows)
        discounts = sorted({int(float(r[2])) for r in rows})
        note += f"。原价合计 {gross:.2f}，各行折扣 {discounts}%。"
        if answer is None and possible:
            record(i, WRONG, note)
        else:
            record(
                i, SCOPE, note.lstrip("。") + "政策按金额，题面没说明折扣按行还是整单。"
            )
    elif answer is None and possible:
        record(i, WRONG, note)
    elif len(possible) > 1 and answer in possible and i != 580:
        record(i, MULTI, note)
    elif i == 580:
        record(i, SCOPE, note + "。AI Cirku-Tech 条款仅写必须考虑，强制性存疑。")
    else:
        record(i, PASS, note, possible[0])

if set(results) != set(dev):
    raise ValueError("Review incomplete")


def report():
    revisions = json.loads(Path(__file__).with_name("reviewed_dev60.json").read_text())
    print("# B2B 单轮 Dev 60 逐题核验\n")
    print(
        "下列分类针对原题。新版默认评测保留 35 题，修订 25 题。具体规则见 [评测说明](evaluation.md#评测集)。\n"
    )
    print(
        " · ".join(
            f"{status} {n}"
            for status, n in Counter(s for s, _ in results.values()).items()
        )
    )
    print("""
依据 Salesforce/CRMArenaPro 8c055f5 与 CRMArena 1bc73aa 原始数据库。运行 `python3 agent/scripts/audit_dev60.py` 可重建表格。任务、原库版本变化时脚本会停止，需重新审阅语义映射。核查对象是题目及参考标签，未测试模型抽取器或裁判稳定性。

统计区间左闭右开。处理时长按创建日期筛选，仅计已结且全程只分配一次的工单。转单资格按分配记录计算，转出数包含零。销售额使用订单明细数量乘单价。路由按题面优先级排序。产品语义与通话由人工阅读原文判断。配置题核对数量、捆绑和互斥，价格审批另查折扣。支持表示上述口径下有直接依据。口径敏感、多解和证据不足均不等同于官方错标。

| 原题 | 类型 | 官方参考 | 原题结论 | 证据 | 默认题号 | 当前参考 |
|---|---|---|---|---|---|---|""")
    for i in dev:
        s, note = results[i]
        current = revisions.get(str(i), ts[i])
        print(
            f"| {i:04d} | {ts[i]['task']} | {ts[i]['answer'][0]} | {s} | {note} | {current['idx']:04d} | {current['answer'][0]} |"
        )


if __name__ == "__main__":
    report()
