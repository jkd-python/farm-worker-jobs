# Admin overview and completion CSV

Design discussion only. This is not an implementation or a production change. Keep the draft unmerged.

## What the overview should answer

- **Open:** What work is still actionable? Separate upcoming from due today rather than conflating them.
- **Overdue:** Which open jobs have missed their due date? Keep this as a subset of Open so totals are not mistaken for mutually exclusive categories.
- **Blocked:** Which actionable jobs have a blocker? Show this filter once the “Can’t do it” feature is available. Blocked work can also be overdue; never count it as complete.
- **Completed this week:** What did the crew actually complete? Use recorded completion times, not scheduled due dates. Propose Monday through Sunday in America/Chicago, with that week’s date range visible.

## Starting proposal

- One admin-only overview with tappable counts leading to matching rows and filters. Reuse the existing job classifications rather than inventing a second definition of overdue or due today. Start with a compact list, not charts.
- Put **Export completions CSV** in the Completed view. Export the chosen date range and any active worker filter, with scope visible before download. One row per completion, including recurring completions; the export should agree with the visible completed count for the same filters.
- Proposed CSV columns: completion date and time (Central), job display name, and worker display name. No internal IDs, serials, hashes, or hidden fields. Do not publish sample production data. Treat actual exports as admin-only.
- Defer an evening summary until the overview rules and counts are settled.

## Decisions to compare

1. One screen with counts and filters, or a separate Completed screen?
2. Current week as the default, with selectable dates now or in a later release?
3. Does a worker filter belong in the first release, and which minimum CSV columns are useful without adding unnecessary personal data?
