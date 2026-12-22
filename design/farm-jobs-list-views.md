# Design only: Farm Jobs Lists

## Current behavior
Admin → Lists displays Fields and Equipment in one long screen. Both use editable display-name rows.

## Proposed behavior
- Two labeled views, Fields and Equipment. Default to Fields; use tabs while both labels fit and a labeled dropdown on narrow screens. Keep one list visible and retain the current selection through refresh or a sync-status update. Keep the sync control and status above the selector.
- Fields is read-only and prints each source Field Name as supplied by the import, preserving its spelling, capitalization, spaces and punctuation. Treat the name as plain text. Show no rename inputs or Save name buttons for Fields.
- Use a dedicated source-name field in the view if the current synced data does not retain the original separately. Do not substitute Deere IDs, serials, hashes or descriptor text. A missing source name gets a neutral fallback such as “Imported name unavailable” until sync can populate it.
- Do not overwrite existing custom display names, stored relationships or historical check-offs. This proposal changes the Fields view in Lists only. Equipment’s display-name editing and labels in job pickers/reports remain unchanged unless a later decision broadens scope.
- Keep the selector extensible rather than hard-coding a permanent two-panel layout. Grain Bins is a future module, potentially with product/inventory and fan status, not an empty tab, new integration, or monitoring feature in this proposal.

- Equipment shows the latest synced Deere engine-hour reading next to its display name, using the existing `EngineHours` and `EngineHoursAt` data. Label it “Last reported” with the reading timestamp in Central time, not as a live meter; keep the timestamp of an older retained reading after an unsuccessful sync. Show “Hours unavailable” for a missing reading, and distinguish a present reading whose report time is unavailable. Keep hours read-only and existing Equipment name editing unchanged. Do not add a polling service or expose internal IDs.

## Verification for implementation
Compare Fields rows with an actual import, including a legacy renamed field, missing source name, duplicate names and punctuation. Check keyboard use and a phone-width viewport, that only the selected list renders, existing Equipment editing still works, sync stays available, no internal identifiers or descriptors become visible, and Equipment correctly displays a zero, decimal, missing, or older retained reading with its own timestamp (not the overall sync time).

Discussion only; no application changes, deployment, or merge.
