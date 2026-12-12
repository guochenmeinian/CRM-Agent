---
name: hr-essentials
description: "HR case and task statuses, approvals, priorities and notifications, HR profile values and offboarding, assignment and escalation rules, and the service catalog and knowledge links."
---
# HR essentials

## Case statuses
A new case starts in draft. Allowed moves:
- draft or ready goes to work_in_progress, awaiting_approval or cancelled.
- work_in_progress goes to awaiting_acceptance or closed_complete.
- awaiting_approval goes to work_in_progress if rejected, or closed_complete if approved.
- cancelled is final.

The policy decides the moves for suspended and closed_incomplete, whether draft must pass through ready, and whether work_in_progress requires assigned_to.

Moving to work_in_progress generates tasks from the service template. A case cannot close until every mandatory task is closed or inactive (active=false). A case that needs authorization, such as time off or a promotion, goes to awaiting_approval. Its request_status then goes from requested to approved or rejected, set only by a manager or admin.

## Case fields
- Priority is critical, high, moderate (default), low or planning.
- short_description is 30–120 chars: "Service: <service>, Subject: <subject>, Detail: <detail>."
- Task statuses are draft, ready, work_in_progress, closed_complete, closed_incomplete and cancelled.
- If the SLA resolution time is exceeded, set the escalation flag. Where a reason is defined, it is "SLA breach risk due to <reason>, Manager notified."

## Notifications
Types are report, update, alert, reminder, solution_proposal and other. `hr__send_notification` defaults to other, so always pass the type. Some policies require an alert to the assignee on assignment and an update on a new case.

## Assignment and escalation
- The assignee must be active and a member of the assignment group. Some policies say to add them to the group first.
- To escalate, set the case's assignment_group to the escalate_to of the rule whose escalate_from is its current group.

## Profiles
- Onboarding needs an existing user with no profile, so create the user first if missing.
- type is full-time, part-time or contractor. location_type is Hotdesk, Office Based or Remote.
- manager must reference an active profile.
- Offboarding sets employment_end_date to today. Bulk offboarding skips profiles already offboarded and never offboards the caller.

## Catalog and knowledge
- Build a new service in order: topic category, topic detail, service template, then the HR service.
- `hr__create_knowledge_article` defaults to state published and visibility internal. Set both when the request says otherwise. The title is 30–120 chars: "Resolution Guide: <topic> fulfillment steps for <subject>."
- Only published articles may be linked, once per case. used_as is suggested (found by search at case creation, the tool default), applied (linked while working the case) or resolution (holds the final fix, or written after resolution). Some policies require a resolution article before a case with a novel fix closes.

If this conflicts with the system policy in your instructions, the policy wins.
