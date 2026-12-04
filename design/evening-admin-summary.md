# Evening admin summary

Design discussion only. No implementation, live data, or release changes. Keep this draft unmerged.

## Starting proposal

- An admin can opt in to at most one evening digest per day, at a fixed Central time initially. Start with 6:30 p.m. America/Chicago as a discussion default.
- Show completed work recorded during that Central calendar day through the send-time cutoff, plus still-open overdue and blocked work as of the cutoff. A job can be overdue and blocked: count it under both labels where useful, but show it once in the detail and do not present the totals as additive.
- Keep the lock-screen text generic, such as “Your Farm Jobs summary is ready.” Open the authenticated admin overview or digest view for details. Do not show worker names, job names, or counts on the lock screen.
- Suggest skipping evenings with no relevant activity or outstanding blockers/overdue work. Discuss whether unchanged carryover should routinely prompt an alert and how an admin can still find a quiet day's view.
- Reuse the approved completion, overdue, and blocked classifications instead of maintaining separate definitions. Discuss whether this needs both the admin overview and blocked-job feature live before it can be useful.

## Decisions to compare

1. Push with an in-app detail view, in-app only, or another channel? Which opt-in and timing controls belong in the first version?
2. How should the detail handle overlapping overdue and blocked jobs and jobs completed after cutoff?
3. When are empty or unchanged evenings worth sending? Which prerequisite features must be available before launch?
