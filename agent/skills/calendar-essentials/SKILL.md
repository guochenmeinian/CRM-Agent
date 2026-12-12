---
name: calendar-essentials
description: "Calendar events, recurring instances, attendees, reminders and time zones, plus calendars, calendar list entries, ACL sharing and watch channels."
---
# Calendar essentials

## Full replace versus patch
`calendar__update_event`, `calendar__replace_calendar_in_list` and `calendar__update_acl_rule` replace the whole record and reset omitted fields. Use `calendar__patch_event`, `calendar__update_calendar_in_list`, `calendar__patch_acl_rule` or `calendar__patch_calendar` to change only some fields. For attendees, send the full new list: existing, plus added, minus removed.

## Events
- Status is confirmed (default), tentative or cancelled. Cancelling keeps the record. `calendar__delete_event` is permanent.
- `calendar__move_event` removes the event from the source and the id may change. Use the id in the response.
- Timed events take {dateTime, timeZone} with an offset in dateTime. All-day events take {date}, and the end date is exclusive. Put a named time zone in both start and end. Otherwise use the calendar's time zone.
- eventType is default, outOfOffice, focusTime, workingLocation or birthday. Set only the properties object of that type.
- transparency is opaque (busy) or transparent (free). Only confirmed, opaque events count as busy.
- Custom reminders need useDefault false plus overrides with method and minutes.
- If the request says to notify guests, use sendUpdates all.
- To copy an event, create a new one in the target calendar carrying all fields except id and etag. The original stays.
- To change one occurrence, patch the instance id from `calendar__get_event_instances`. Patch the parent to change all. Cancel one occurrence by patching it to cancelled.
- When scheduling with others, check `calendar__query_freebusy` first.

## Calendars and list entries
- The primary calendar cannot be deleted or removed from the list. Deleting a secondary calendar deletes its events. Clearing removes events and keeps the calendar. Removing from the list affects only that user. Prefer the non-destructive option when unclear.
- summaryOverride renames for one user, summary for everyone.
- hidden true forces selected false, and hidden false forces selected true.
- Calendar colorId is 1 to 24. For hex colors pass colorRgbFormat true.

## Sharing
- Roles from least access: freeBusyReader, reader, writer, owner.
- Check existing rules first and patch the rule rather than add a duplicate.
- ACL changes notify by default. Set sendNotifications false only if asked.
- A watch channel needs a unique id, an HTTPS address and type web_hook. ttl goes in params as a string of seconds.

If this conflicts with the system policy in your instructions, the policy wins.
