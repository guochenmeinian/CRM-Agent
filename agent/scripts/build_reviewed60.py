"""Build a local review set without editing the official corpus or evaluation defaults."""

import json
from collections import Counter
from copy import deepcopy
from pathlib import Path

from audit_dev60 import PASS, dates, groups, kb, q, ref, results, ts

OUT = Path(__file__).with_name("reviewed_dev60.json")
# Each answer is a literal span from the identified public article.
knowledge = {
    680: (
        "Return Policy for Purchased Items",
        "What is the return request window from the original purchase date?",
        "30 days",
    ),
    730: (
        "Return Policy for Purchased Items",
        "After inspection of returned items, how long does a typical refund take?",
        "7-10 business days",
    ),
    770: (
        "Installation Timeline Policy",
        "What installation time is planned for a batch of 15 units?",
        "7 days",
    ),
    697: (
        "Addressing Support Response Delays",
        "Which named upgrade expedites support access for users facing response delays?",
        "Priority Support Upgrade",
    ),
    723: (
        "Volume-Based Discounts",
        "What is the highest volume discount percentage for a $25 purchase?",
        "15%",
    ),
}


def build(i):
    task = deepcopy(ts[i])
    if results[i][0] == PASS:
        return task
    task["idx"] = 10000 + i
    meta = task["metadata"]
    if i in knowledge:
        title, question, answer = knowledge[i]
        (body,) = [body for name, (_, body) in kb.items() if title in name]
        if answer not in body:
            raise ValueError(i)
        task["query"] = question + " Return only the short answer."
        task["answer"] = [answer]
    elif i in groups["sales_amount_understanding"]:
        meta["required"] = (
            "Sum OrderItem.Quantity times UnitPrice by Order.OwnerId using Order.EffectiveDate only.\n"
            + meta["required"].strip().splitlines()[-1].strip()
        )
        a, b = dates(i)
        meta["required"] += (
            f"\nUse the date interval [{a}, {b}), excluding the end date."
        )
    elif i in (1180, 1197):
        task["query"] = task["query"].replace(
            "lowest average number of transfers", "fewest transfers"
        )
        meta["required"] += (
            "\nCount only agents who transferred at least one case out in this period. Rank by total transfers out."
        )
        a, b = dates(i)
        rows = q(
            """SELECT OldValue__c FROM CaseHistory__c WHERE Field__c='Owner Assignment'
            AND CreatedDate>=? AND CreatedDate<? AND OldValue__c IN (
            SELECT NewValue__c FROM CaseHistory__c WHERE Field__c='Owner Assignment'
            AND CreatedDate>=? AND CreatedDate<? GROUP BY 1 HAVING count(DISTINCT CaseId__c)>1)
            GROUP BY 1""",
            a,
            b,
            a,
            b,
        )
        if [r[0] for r in rows] != task["answer"]:
            raise ValueError(i)
    elif i in (17, 43):
        meta["required"] += (
            "\nFlag only explicit blockers. Silence is not a failure. A quoted price above budget is a Budget blocker unless an adjustment was confirmed in the call."
        )
        if i == 43:
            task["answer"] = ["Budget"]
    elif i == 1957:
        task["query"] = task["query"].replace("a month back", "30 days ago")
    elif i == 1990:
        task["query"] = (
            "Which cloud-based design collaboration tool for global teams did my account purchase five days ago? Return only its product Id."
        )
        rows = q(
            """SELECT DISTINCT p.Id FROM Contact c JOIN "Order" o ON o.AccountId=c.AccountId
            JOIN OrderItem l ON l.OrderId=o.Id JOIN Product2 p ON p.Id=l.Product2Id
            WHERE c.Id=? AND o.EffectiveDate='2023-06-25' AND p.Description LIKE '%global%'""",
            ref(i),
        )
        if [r[0] for r in rows] != task["answer"]:
            raise ValueError(i)
    elif i in groups["quote_approval"]:
        strict = i in (1760, 1777, 1803)
        test = (
            "does any line have a discount different from the highest eligible percentage"
            if strict
            else "does any line exceed the highest eligible discount percentage"
        )
        task["query"] = (
            f"For this quote, {test}? Check volume discounts only. Determine the percentage from the total undiscounted amount in dollars. Return the violated knowledge article Id, or None if compliant."
        )
        meta["required"] = (
            f"Quote Id: {ref(i)}. Use Quantity times UnitPrice before discount. The Discount field is in percentage points."
        )
        lines = q(
            "SELECT Quantity*UnitPrice,Discount FROM QuoteLineItem WHERE QuoteId=?",
            ref(i),
        )
        if sum(r[0] for r in lines) < 20:
            raise ValueError(i)
        violation = any(
            (float(r[1]) != 15 if strict else float(r[1]) > 15) for r in lines
        )
        task["answer"] = [kb["Volume-Based Discounts"][0] if violation else None]
    elif i in (580, 630, 597, 623):
        rule, article = {
            580: ("per-product quantity caps", "Product Quantity Limits"),
            630: ("per-product quantity caps", "Product Quantity Limits"),
            597: ("mutually incompatible products", "Product Exclusion Constraints"),
            623: ("required companion products", "Mandatory Bundles for Quotes"),
        }[i]
        task["query"] = (
            f"Check this quote only for {rule}. Apply per-order rules to the entire quote. Return the violated knowledge article Id or None if compliant."
        )
        task["answer"] = [kb[article][0]]
    else:
        raise ValueError(f"Missing review decision {i}")
    return task


if __name__ == "__main__":
    tasks = [build(i) for rnd in zip(*groups.values(), strict=True) for i in rnd]
    if len({t["idx"] for t in tasks}) != 60 or set(
        Counter(t["task"] for t in tasks).values()
    ) != {5}:
        raise ValueError("Unexpected task distribution")
    changes = {
        str(t["idx"] - 10000): {
            "idx": t["idx"],
            "task": t["task"],
            "query": t["query"],
            "required": t["metadata"]["required"],
            "answer": t["answer"],
        }
        for t in tasks
        if t["idx"] >= 10000
    }
    if len(changes) != 25:
        raise ValueError("Unexpected replacement count")
    OUT.write_text(json.dumps(changes, ensure_ascii=False, indent=2) + "\n")
    print(f"Built {len(changes)} B2B single-turn replacements")
