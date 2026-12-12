---
name: itsm-essentials
description: "ITSM incident states and priority matrix, incident SLAs, escalation and notifications, problem and change states and mappings, CI and service statuses, and knowledge links."
---
# ITSM essentials

## Incident states
New incidents start as new. Allowed moves:
- new goes to in_progress, on_hold or resolved.
- in_progress goes to on_hold or resolved.
- on_hold goes back to in_progress.
- resolved goes to closed. Reopening depends on the policy.

on_hold needs an on_hold_reason of Awaiting Change, Awaiting Caller or Awaiting Problem. resolved needs resolution_notes (at most 2000 chars) and a resolution_code: Duplicate, Known Error, No resolution provided, Resolved By Caller, Resolved By Problem, Resolved By Change, Solution Provided, Workaround Provided or User error. An incident cannot close while a related change is not closed.

## Priority
Priority is impact times urgency. For high, medium and low urgency: high impact gives critical, high, moderate. Medium impact gives high, moderate, low. Low impact gives moderate, low, planning. Problems use the same matrix.

`itsm__create_incident` defaults priority to planning whatever the impact and urgency, so always pass the matrix value.

The assignee must be an active agent or manager and a member of the assignment group.

## SLA and escalation
- On hold, set the incident SLA stage to paused. Resume it on return to in_progress.
- On an SLA breach, escalate and notify the manager. The incident has no escalation field. Some policies record it as worknotes "Escalated".

## Problems
- States are new, assess, root_cause, fix_in_progress, resolved and closed.
- Link each affected incident by setting its problem field.
- When a workaround is found, fill workaround, set fix_in_progress, and copy the notes to the linked incidents and relevant knowledge articles.
- A problem may close only after the permanent fix was implemented through a linked normal or emergency change.

## Changes
- States are new, assess, authorize, scheduled, implement, review, closed and canceled.
- Priority is critical, high, moderate or low. Text fields are at most 120 chars. There is no type field. cab_required is the related flag.
- close_code is successful, successful_with_issues or unsuccessful.
- Map the fixing change to its problem and impacted incidents with `itsm__map_change_request`.

## CIs and services
- CI status is in_stock, in_use, maintenance, retired or disposed. Only in_use or maintenance CIs may be linked to incidents.
- Service and offering status is operational, non-operational, repair_in_progress, ready or retired.
- To retire a CI, service or offering, set its status to retired. Then find open incidents referencing it with `itsm__list_incidents` by configuration_item, service or service_offering, and handle them as the request says.

## Knowledge
- States go draft, review, published, retired.
- After an incident is created, search knowledge and link matches as suggested. Use applied for knowledge used while working, and resolution for the article that fixed it or was written after resolution.
- To change used_as, remove the link and link again.

If this conflicts with the system policy in your instructions, the policy wins.
