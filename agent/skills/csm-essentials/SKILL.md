---
name: csm-essentials
description: "Customer case states, priorities and assignment, entitlement and installed-product checks, case SLAs and escalation, knowledge articles and links, notifications, and the enum values of CSM records."
---
# CSM essentials

## Case states
A new case starts in new. Allowed moves:
- new goes to in_progress, pending or resolved.
- in_progress goes to pending or resolved.
- pending goes to in_progress or resolved.
- resolved goes to closed. Reopening to new depends on the policy.
- canceled is for an invalid case.

Never close directly: update to resolved, then to closed in a separate update with closed_on set.

## Case fields
- Priority is critical, high, moderate or low. Use moderate when none is given.
- short_description is 30–120 chars, for example "Product: <product name>, Issue: <...> is not working as expected."
- The contact, product and installed product must belong to the case account. The product must be active, and the installed product in_use.
- The assignee must be an active agent or manager, and a member of the assignment group if one is set.

## Entitlements
An entitlement is valid only if it is active, its contract is active with today between start_date and end_date, its product_id equals the case product or is empty, and, if max_cases_per_month is above 0, the account's cases this month for that scope are below the limit. Without a valid one, no service level commitments apply.

## SLAs and escalation
- When a case moves to in_progress, link the active SLA definition whose applies_to_priority equals the case priority, with stage in_progress. Avoid duplicates.
- When a case goes pending, pause the case SLAs whose definition has pause_on_pending. Resume with in_progress.
- To escalate, set escalation to true and escalation_reason to urgency, vip, impact, breach_risk or customer_request. Whether escalation raises priority depends on the policy.

## Knowledge
- State is draft, published or retired. Only published articles may be linked. Customers only see external articles.
- used_as is suggested (found by search), resolution (helped resolve the case, or written after it), or applied otherwise.
- Title and body are each 30–120 chars. Title: "Issue Resolution related to <issue>, step-by-step guide". Body: "This kind of issues are tackled by Assignment Group: <group>, Assigned to: <user>. Steps to resolve the issue: <steps>, Suggested Priority: <priority>." Set product_id to the case product.
- When closing a case with no relevant article, create one, publish it, and link it as resolution.

## Notifications
Send to the contact's portal user email. Types are report, update, alert, reminder, solution_proposal, next_steps and other. To send an article, include its knowledge_id.

If this conflicts with the system policy in your instructions, the policy wins.
