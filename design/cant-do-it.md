# “Can’t do it” for Farm Jobs

Design proposal only. No app code, release changes, or live data. This draft is for discussion; close it without merging once a decision is made.

## Goal

A worker can say why a job is stuck, so the crew and an admin can tell a blocker from a job nobody has reached yet.

## Starting proposal

- In an assigned job’s detail, add **Can’t do it** alongside, but clearly separate from, **Mark done**. Require a short reason. The job remains open and is visibly **Blocked**; this never counts as a completion.
- Keep blocked work visible at its normal due status and show why it is blocked. The worker who reported it can clear the flag when they can continue. An admin can see the flagged job, clear it, or reassign it without losing the blocker context.
- Decide if quick reasons such as **Need parts**, **Need help**, and **Weather** are worth the extra interface, or if one short note is better for the first version.
- If reporting while offline is supported, distinguish **Waiting to sync** from a confirmed report. Decide what happens if a stale offline report arrives after an admin clears, reassigns, or completes the job.
- For recurring jobs, decide whether a flag attaches to the current occurrence only, or carries forward for a persistent blocker. The design must not silently skip a recurrence.

## Out of scope

Notifications, exports, an evening summary, and implementation. Do not use real job names, worker names, or production data in this discussion.
