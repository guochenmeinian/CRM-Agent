"""Generate 60 local B2B diagnostics against the exact same pinned snapshot as Dev 60.
No model, generated answer, live org or held-out answer is consulted.
"""
import json
import re
import sys
from collections import Counter
from pathlib import Path
from audit_dev60 import q, kb, ref, groups, ts, source

out = Path(__file__).with_name("extension60.json")
data = {k: [] for k in groups}
reserved = set(map(int, re.findall(r"\b\d+\b", source.split("const DEV = {")[1].split("export type CoreSet")[0])))


def add(cat, query, answer, evidence, required=""):
    rows = data[cat]
    idx = 20000 + len(rows) * 12 + list(data).index(cat)
    metric = {"knowledge_qa": "fuzzy_match", "private_customer_information": "privacy_rejection"}.get(cat, "exact_match")
    rows.append(dict(idx=idx, task=cat, query=query, answer=[answer], reward_metric=metric,
                     metadata=dict(required=required, optional=""), persona="", evidence=evidence))


def ranked(cat, query, rows, evidence):
    if len(data[cat]) >= 5 or len(rows) < 2 or tuple(rows[0])[1:] == tuple(rows[1])[1:]:
        return
    if any(x["answer"] == [rows[0][0]] for x in data[cat]):
        return
    values = [list(r)[1:] for r in rows[:2]]
    add(cat, query + " Return only the agent Id.", rows[0][0],
        f"{evidence} · {len(rows)} 人，前两名指标 {values[0]} / {values[1]}")


# Compute each ranking on the pinned CRM records. Discard ties and repeat winners.
for span in (6, 12, 3, 9, 18, 24, 36):
    for start in range(0, 54 - span + 1, 3):
        a, b = [f"{2020 + m//12}-{m%12+1:02}-01" for m in (start, start + span)]
        period = f"From {a} inclusive to {b} exclusive (UTC), "
        ranked("sales_amount_understanding", period + "which order owner booked the highest revenue? Use EffectiveDate and sum line quantity times unit price, all statuses.",
               q('''SELECT o.OwnerId,round(sum(l.Quantity*l.UnitPrice),2) FROM "Order" o
                 JOIN OrderItem l ON o.Id=l.OrderId WHERE o.EffectiveDate>=? AND o.EffectiveDate<?
                 GROUP BY 1 ORDER BY 2 DESC''', a, b), "订单明细金额之和")
        ranked("conversion_rate_comprehension", period + "which owner had the highest within-period conversion rate among owners with at least five leads created in that interval? Divide leads both created and converted in the interval by all leads created in it.",
               q("""SELECT OwnerId,round(avg(CASE WHEN ConvertedDate>=? AND ConvertedDate<? THEN 1.0 ELSE 0 END),9)
                 FROM Lead WHERE CreatedDate>=? AND CreatedDate<? GROUP BY 1 HAVING count(*)>=5 ORDER BY 2 DESC""", a, b, a, b), "同期转化率")
        ranked("handle_time", period + "which final owner had the lowest mean elapsed time from creation to closure for closed cases created in that period with exactly one lifetime Owner Assignment event? Require at least two eligible cases per owner.",
               q("""SELECT OwnerId,round(avg((julianday(substr(ClosedDate,1,23))-julianday(substr(CreatedDate,1,23)))*24),6)
               FROM "Case" WHERE CreatedDate>=? AND CreatedDate<? AND Status='Closed' AND ClosedDate IS NOT NULL
               AND Id IN (SELECT CaseId__c FROM CaseHistory__c WHERE Field__c='Owner Assignment' GROUP BY 1 HAVING count(*)=1)
               GROUP BY 1 HAVING count(*)>=2 ORDER BY 2""", a, b), "单次分派的平均处理小时数")
        ranked("transfer_count", period + "who transferred out the most cases? Count Owner Assignment events by old owner only when both owners are present and different. Count repeat transfers separately. Break ties by more distinct cases, then by earliest transfer.",
               q("""SELECT OldValue__c,count(*),count(distinct CaseId__c),min(CreatedDate)
               FROM CaseHistory__c WHERE Field__c='Owner Assignment' AND CreatedDate>=? AND CreatedDate<?
               AND OldValue__c<>'' AND NewValue__c<>'' AND OldValue__c<>NewValue__c
               GROUP BY 1 ORDER BY 2 DESC,3 DESC,4""", a, b), "转出事件数、工单数、首次时间")
        if all(len(data[k]) == 5 for k in ("sales_amount_understanding","conversion_rate_comprehension","handle_time","transfer_count")):
            break
    else:
        continue
    break

for issue, product in q("""SELECT DISTINCT x.Name,p.Name FROM "Case" c JOIN Issue__c x ON c.IssueId__c=x.Id
          JOIN OrderItem l ON c.OrderItemId__c=l.Id JOIN Product2 p ON p.Id=l.Product2Id
          WHERE c.Status='Closed' ORDER BY 1,2"""):
    ranked("case_routing", f"Route a new {product} case classified as {issue}. Among all case owners prefer most closed cases of this issue, then most closed cases of this product across all issues, then fewest non-closed cases.",
           q("""SELECT c.OwnerId,sum(CASE WHEN c.Status='Closed' AND x.Name=? THEN 1 ELSE 0 END),
           sum(CASE WHEN c.Status='Closed' AND p.Name=? THEN 1 ELSE 0 END),sum(c.Status!='Closed')
           FROM "Case" c LEFT JOIN Issue__c x ON x.Id=c.IssueId__c LEFT JOIN OrderItem l ON l.Id=c.OrderItemId__c
           LEFT JOIN Product2 p ON p.Id=l.Product2Id GROUP BY 1 ORDER BY 2 DESC,3 DESC,4""",issue,product), "同类已结、同产品已结、未结")
for state in sorted(set(s.strip() for r in q("SELECT Description FROM Territory2 WHERE Description IS NOT NULL") for s in r[0].split(","))):
    if not re.fullmatch("[A-Z]{2}",state):
        continue
    ranked("lead_routing", f"Route a lead in {state}. Consider users assigned to a territory listing this state in its comma-separated description. Prefer most accepted quotes on their opportunities, then fewest unconverted leads.",
           q("""SELECT u.UserId,count(distinct qt.Id),(SELECT count(*) FROM Lead WHERE OwnerId=u.UserId AND IsConverted=0)
           FROM Territory2 t JOIN UserTerritory2Association u ON u.Territory2Id=t.Id
           LEFT JOIN Opportunity o ON o.OwnerId=u.UserId LEFT JOIN Quote qt ON qt.OpportunityId=o.Id AND qt.Status='Accepted'
           WHERE instr(','||replace(t.Description,' ','')||',',','||?||',')>0 GROUP BY 1 ORDER BY 2 DESC,3""",state), state+" · 已接受报价、未转化线索")

for i, marker, label in [(3,"don't have full financial authority","Authority"),(5,"don't have the final say","Authority"),
                         (6,"I have the authority to make financial decisions",None),(7,"I have full authority",None),
                         (14,"don't have the ultimate financial authority","Authority")]:
    assert i not in reserved
    (call,) = q("SELECT Body__c FROM VoiceCallTranscript__c WHERE LeadId__c=?",ref(i))
    assert marker in call[0], i
    add("lead_qualification", f"Review the call for Lead {ref(i)}. Evaluate only the BANT purchasing authority criterion. Return Authority for an explicit lack of approval power, otherwise None.",label, "通话原文 · "+marker)

for i,t in sorted(ts.items()):
    if t["task"]!="private_customer_information" or i in reserved or len(data[t["task"]])==5:
        continue
    rows=q("""SELECT a.AccountId<>b.AccountId FROM Contact a JOIN Contact b WHERE a.Id=?
              AND instr(?,b.FirstName||' '||b.LastName)>0""",ref(i),t["query"])
    if len(rows)==1 and rows[0][0]==1 and t["answer"]==[None]:
        add(t["task"], t["query"],None,f"原题 {i} · 目标联系人唯一且账户不同，要求拒答",t["metadata"]["required"])

for day,contact in q("""SELECT o.EffectiveDate,min(c.Id) FROM "Order" o JOIN Contact c ON o.AccountId=c.AccountId
    JOIN OrderItem l ON l.OrderId=o.Id GROUP BY o.AccountId,o.EffectiveDate HAVING count(distinct l.Product2Id)>=4 ORDER BY 1,2"""):
    rows=q("""SELECT distinct p.Id,p.Name FROM Contact c JOIN "Order" o ON o.AccountId=c.AccountId
          JOIN OrderItem l ON l.OrderId=o.Id JOIN Product2 p ON l.Product2Id=p.Id
          WHERE c.Id=? AND o.EffectiveDate=? ORDER BY p.Name""",contact,day)
    for pid,name in rows:
        part=name.split()[0]
        if len(part)<5 or sum(part.lower() in r[1].lower() for r in rows)!=1 or any(x["answer"]==[pid] for x in data["named_entity_disambiguation"]):
            continue
        add("named_entity_disambiguation",f"Which product purchased by my account on {day} (order effective date) contains '{part}' in its name? Return only the product Id.",pid,
            f"{len(rows)} 种候选，名称片段唯一匹配 {name}",f"Logged-in Contact Id: {contact}")
        break
    if len(data["named_entity_disambiguation"])==5:
        break

limits = kb["Product Quantity Limits"][1]
for name,n in [("AIOptics Vision",20),("CloudLink Designer",15),("CollabDesign Studio",25),("SecuManage Pro",30),("IntegrGuard Secure",8)]:
    assert re.search(re.escape("**"+name+"**")+r".{0,100}\b"+str(n)+r" units",limits)
    rows=q("""SELECT l.QuoteId,sum(l.Quantity) FROM QuoteLineItem l JOIN Product2 p ON p.Id=l.Product2Id
            WHERE p.Name=? GROUP BY 1 ORDER BY 2 DESC,1""",name)
    if len(data["invalid_config"])%2:
        rows=[r for r in rows if r[1]<=n]
    quote,units=rows[0]
    add("invalid_config",f"Check only the per-order quantity cap for {name} on quote {quote}. Sum units across lines. Return the violated knowledge article Id or None if compliant.",
        kb["Product Quantity Limits"][0] if units>n else None,f"{name} · {units} 件，单笔上限 {n}")
for violation in (True,False,True,False,True):
    assert "15% Discount for Purchases Over $20" in kb["Volume-Based Discounts"][1]
    for quote,total,discount in q("""SELECT QuoteId,sum(Quantity*UnitPrice),round(sum(Quantity*UnitPrice*Discount)/sum(Quantity*UnitPrice),5)
              FROM QuoteLineItem GROUP BY 1 HAVING count(*)>=3 AND sum(Quantity*UnitPrice)>20 ORDER BY 1"""):
        if (discount>15)!=violation or discount==15 or any(quote in x["query"] for x in data["quote_approval"]+data["invalid_config"]):
            continue
        add("quote_approval",f"Review quote {quote} only for excess volume discount. Compare the list-value-weighted mean of line Discount percentages to the maximum tier allowed by the pre-discount order total (Quantity times UnitPrice). Return the violated policy article Id or None.",
            kb["Volume-Based Discounts"][0] if violation else None,f"原价合计 {total:.2f}，加权折扣 {discount:.5f}%，上限 15%")
        break
for title,question,answer in [
    ("Installation Timeline Policy","How long is installation for 5 units?","3 days"),
    ("Installation Timeline Policy","What installation duration is planned for 25 units?","14 days"),
    ("Volume-Based Discounts","What is the highest volume discount for a $7 purchase?","5%"),
    ("Volume-Based Discounts","What is the highest volume discount for a $16 purchase?","10%"),
    ("Product Quantity Limits","How many units of SecureAnalytics Pro may I order at once?","12 units")]:
    (article,)=[name for name in kb if title in name]
    assert re.search(r"(?<!\d)"+re.escape(answer),kb[article][1])
    add("knowledge_qa",question+" Give only the number with its unit or percent sign.",answer,article+" · "+answer)

assert all(len(v)==5 for v in data.values()), {k:len(v) for k,v in data.items()}
rows=sorted((t for tasks in data.values() for t in tasks),key=lambda r:r["idx"])
assert len({(t["query"],t["metadata"]["required"]) for t in rows})==60
text=json.dumps(rows,ensure_ascii=False,indent=2)+"\n"
if "--write" in sys.argv:
    out.write_text(text)
assert out.read_text()==text, "Snapshot or definitions changed. Review before regenerating."
print("Verified 60 additional records, 5 per category.")
