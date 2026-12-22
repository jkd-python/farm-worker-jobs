# Farm Worker Jobs

A phone checklist for the Dickson Farm crew. Crew members pick their name, see the weekly, monthly, and one-time jobs assigned to them, and can check one off with a note and a photo while out of signal. Jon edits jobs and people in the app or straight in the Google Sheet. A script on the existing Linux box pulls fields and equipment from John Deere.

Nothing in this repo costs money. Do not register a new Deere app, and do not copy tokens or client secrets into the Sheet, Apps Script, or git.

## Why the phone app is not served by Apps Script

An Apps Script web app does not load as the top window. `script.google.com` redirects, and the page runs inside a cross-origin frame on `script.googleusercontent.com`. A service worker cannot register through that redirect (`The script resource is behind a redirect`), and you cannot attach a web app manifest to Google's top-level page. iOS Add to Home Screen and Android install both need the manifest, the service worker, and the page on an origin you control.

So this repo splits the work:

- `docs/` is a static PWA (manifest, service worker, icons, the screens, IndexedDB queue). Cloudflare Workers serves it as static assets on the free plan at https://jobs.dicksonfarm.workers.dev.
- `apps-script/` is the bound script. Deploy it as a web app that answers JSON. The phone posts with `Content-Type: text/plain` so the browser does not send a CORS preflight (Apps Script does not answer OPTIONS). The script runs as Jon and reads and writes the Sheet and the Job Photos folder.
- `sync/` runs on the Linux box, where the Deere token already lives. Apps Script cannot use that token or Deere's localhost redirect.

Open the Cloudflare URL on the phone, not the `/exec` URL. The `/exec` URL is only the API. Visiting it in a browser shows a one-line note.

## Layout

| Path | What it is |
| --- | --- |
| `apps-script/` | Bound Apps Script project, pushed with clasp |
| `docs/` | The PWA Cloudflare Workers serves |
| `sync/deere_sync.py` | Deere pull. One-shot or poll |
| `test/` | Recurrence and sheet-merge tests (`node --test`) |
| `sync/test_deere_client.py` | Config, token, and Deere payload tests |

## Deploy

Do these in order, on a machine signed into Jon's Google account. The Sheet and the script stay on that account. Workers do not need Google accounts.

1. Create a Google Sheet in the Drive folder you want the photos to sit next to. Name it Farm Worker Jobs. Leave the default tab empty.

2. In that Sheet, choose **Extensions → Apps Script**. That creates the bound project. Copy the script ID from **Project settings** (it is also the long id in the script URL). The script ID is not a secret. The sync secret and the Deere token are.

3. Install clasp and log in as Jon (clasp is free):

   ```bash
   npm install -g @google/clasp
   clasp login
   ```

4. In `.clasp.json`, replace `REPLACE_WITH_APPS_SCRIPT_PROJECT_ID` with that script ID. From the repo root:

   ```bash
   clasp push
   ```

   Confirm if clasp asks to overwrite the files that Apps Script created. The files in `apps-script/` are the whole project.

   `clasp create-script --parentId` writes a full `.clasp.json` and replaces `apps-script/appsscript.json` with Google's default, which drops the web app access settings. Restore the repo copy before `clasp push`:

   ```bash
   git checkout -- apps-script/appsscript.json
   ```

5. Deploy the web app. In the Apps Script editor: **Deploy → New deployment → gear icon → Web app**.

   - Execute as: **Me**
   - Who has access: **Anyone**. If the dialog has a longer choice, pick **Anyone, even anonymous**. Workers have no Google login.
   - Deploy, and allow the Sheets and Drive prompts.

   Copy the URL that ends in `/exec`.

   A later `clasp push` does not update the live app. After each push: **Deploy → Manage deployments → pencil → Version: New version → Deploy**.

6. In Apps Script, open **Project settings → Script properties** and add:

   - Property: `SYNC_SECRET`
   - Value: a long random string, for example the output of `openssl rand -hex 24`

   Put the same value on the Linux box (step 11). Do not put it in the Sheet, in `docs/config.js`, or in git. `setup` creates a separate `APP_SECRET` for phone sign-in tokens. Leave that one where it is.

7. In the Apps Script editor, choose the function `setup` and press **Run**. Allow Sheets and Drive if asked. You can also use the **Farm Jobs → Run setup** menu on the Sheet after a reload.

   The log should say the tabs are ready, 31 placeholder fields were seeded, and it should print the Job Photos folder URL. Check:

   - Tabs, in order: Workers, Fields, Equipment, Jobs, Completions, Settings. The tabs include the v1.3 columns and internal history columns. Hand-added columns on Fields and Equipment are `Notes` and `DisplayName`.
   - Fields has the 31 Ops Center names from spec section 9, including `Plot` and `---`. Deere ids are blank until the first sync. No extra names.
   - Equipment has headers only. No invented machines.
   - Jobs and Workers are empty on a fresh install. Add your crew and jobs after setup.
   - Job Photos is a folder next to the spreadsheet (same Drive parent).
   - Running `setup` again does not duplicate the fields.

8. On a fresh install, add the first active admin on the Workers tab. Enter a unique WorkerID, full name, Role `admin`, and Active `TRUE`. Add a temporary plain-text column named `PIN`, enter the six digits in that admin's row, then run the migration command below. The migration hashes admin PINs and removes the temporary column. It is safe to rerun.

   ```bash
   python3 sync/deere_sync.py --migrate-pins
   ```

   The command uses `FARM_JOBS_API_URL` and `FARM_JOBS_SYNC_SECRET`. Add crew in People or on the Workers tab with Role `worker` and blank PIN columns. Add another admin in People if needed.

   **Upgrade to v1.4.** Push the Apps Script files, run `setup` on the existing bound Sheet, and publish a new version of the API deployment before publishing the PWA. Setup renames the old `Assignee` header in place, backfills completion names from the current source rows, and removes v1.3 deleted-worker rows after saving available history. Publish the updated sync script on the box and run or request the next Deere sync to repair old equipment labels. In Equipment, set `DisplayNameEdited` to `Y` to protect any existing custom names that resemble old automatic defaults. Edits through Lists or direct edits to Equipment display names set the flag.


9. Put the `/exec` URL in `docs/config.js`:

   ```js
   window.FARM_JOBS_API_URL = "https://script.google.com/macros/s/DEPLOYMENT_ID/exec";
   ```

   Commit and push that file. Do not put `SYNC_SECRET` in it. The URL is public. Crew sign-in is name-only. Use an admin PIN that you do not use anywhere else.

10. In Cloudflare Workers Builds, connect `jkd-python/farm-worker-jobs` to `jobs` with production branch `main`, root `/`, no build command, and deploy command `npx wrangler deploy`. The root `wrangler.jsonc` serves `docs/`. Verify sign-in at https://jobs.dicksonfarm.workers.dev.

11. On the Linux box, clone this repo (example path `/home/box/farm-worker-jobs`). The Deere token and config are already on the box. Do not copy them into the repo.

    The script reads, and refreshes, `/home/box/.config/deere-mcp/tokens.json`. Override with `DEERE_TOKEN_PATH` or `--tokens`. After a refresh it writes the new access token (and a new refresh token, if Deere sent one) back to that file and keeps the file's permissions.

    It reads `/home/box/.config/deere-mcp/config.toml` when the access token needs a refresh. Override with `DEERE_CONFIG_PATH` or `--config`. The real file is not in this repo. The parser accepts ordinary `key = "value"` lines, `[sections]`, booleans, numbers, and string arrays, and it skips lines it does not understand without printing them. First match wins:

    | What | Keys it looks for | Default |
    | --- | --- | --- |
    | Client id | `client_id`, `clientId`, `oauth.client_id`, `app.client_id`, `deere.client_id`, `credentials.client_id` | none (required only to refresh) |
    | Client secret | `client_secret`, `clientSecret`, and the same prefixes | none (required only to refresh) |
    | Token URL | `token_url`, `tokenUrl`, `oauth.token_url` | `https://signin.johndeere.com/oauth2/aus78tnlaysMraFhC1t7/v1/token` |
    | Platform base | `base_url`, `baseUrl`, `platform_base_url`, `api.base_url`, `deere.base_url` | `https://sandboxapi.deere.com/platform` |
    | Org | `org_id`, `organization_id`, `deere.org_id` | `161145` |

    `tokens.json` needs `access_token`. It may be nested under `token`, `tokens`, `oauth`, or `credentials`. Expiry is `expires_at` (unix seconds, unix milliseconds, or an ISO time) or `expires_in` plus `obtained_at` / `issued_at` / `created_at`. If there is no expiry, the script refreshes before calling Deere. A refresh needs `refresh_token` plus the client id and secret. The script never prints the token or the secret.

    Sandbox (`sandboxapi.deere.com`) versus production (`api.deere.com`) is not confirmed. The default is the sandbox host Farm Bot already uses. Set `DEERE_BASE_URL` to switch. No code change is required. The equipment call is a different host and stays `https://equipmentapi.deere.com/isg/equipment?organizationIds=161145` unless you set `DEERE_EQUIPMENT_URL`.

    One-shot (ignores the button flag, still clears it when the write succeeds):

    ```bash
    cd /home/box/farm-worker-jobs
    FARM_JOBS_API_URL='https://script.google.com/macros/s/DEPLOYMENT_ID/exec' \
    FARM_JOBS_SYNC_SECRET='the same value as SYNC_SECRET' \
    python3 sync/deere_sync.py --once
    ```

    Prefer the env vars over `--secret` so the secret is not on the command line.

    Cron. These times are the box's clock. If the box is not on America/Chicago, change the `10 6` hour. Due dates in the app do not use the box clock. Put the two env lines at the top of the crontab so both jobs see them.

    ```cron
    FARM_JOBS_API_URL=https://script.google.com/macros/s/DEPLOYMENT_ID/exec
    FARM_JOBS_SYNC_SECRET=the-same-value-as-SYNC_SECRET
    10 6 * * * cd /home/box/farm-worker-jobs && /usr/bin/python3 sync/deere_sync.py --once >> /home/box/log/farm-jobs-sync.log 2>&1
    * * * * * cd /home/box/farm-worker-jobs && /usr/bin/python3 sync/deere_sync.py --poll-once >> /home/box/log/farm-jobs-sync.log 2>&1
    ```

    `--poll-once` is quiet when `SyncRequested` is blank. A failed sync clears the flag and writes the error into `LastDeereSyncStatus`, so a bad run does not call Deere every minute. Tap **Sync from Deere** again to retry. The morning `--once` runs either way. `--poll` is the same check in a loop (minimum 30 seconds) if you would rather run one long-lived process than cron.

    The sync matches Fields on `DeereFieldId` and, the first time, on the exact placeholder name. It matches Equipment on `DeereEquipmentId`. Sync updates Deere columns and derives missing or outdated automatic Equipment display names. It keeps Equipment names marked `DisplayNameEdited=Y`, Fields display names, and Notes. Equipment names retain make, model, and unit labels. If the source name consists entirely of identifiers, the app uses the category or type, or “Equipment” when neither is available. A row that disappears from Deere is kept and its `Archived` cell becomes `MissingInDeere`. An empty Deere list is refused when the sheet already has Deere ids, so a bad response cannot stamp every row missing.

## Phone use

Open the Cloudflare URL in the phone browser while you have a signal, sign in, and let My jobs load once. That stores the app and the job list on the phone. Check-off, note, and photo are saved in IndexedDB and sent when the browser is back online. The page tries immediately on reconnect, again when you bring the app to the front, and every 15 seconds while it is open. One photo per check-off (the sheet has one `PhotoLink` cell). The phone shrinks it to about 2000 px on the long edge and 3 MB or less before upload. The file goes in Job Photos and the link is stored on the completion.

Select one or more workers in the job form. In the Sheet, enter their worker IDs separated by commas in `Assignees`. An empty cell means Unassigned. A check-off by one assignee counts for everyone and records who did the work.

**My jobs** shows overdue jobs, calendar jobs due today or in the next seven days, and a separate Service due soon section for near-threshold engine-hour jobs. **Upcoming** shows future calendar deadlines beyond that window as well as later engine-hour jobs, using the same cached assignments when offline. Deadlines use America/Chicago: weekly jobs are due Sunday, monthly jobs are due on the last day of the month, and either can be checked off once its period starts. A calendar job becomes overdue the day after its deadline.

A weekly job is Monday 00:00 through Sunday, America/Chicago. A monthly job is the calendar month. Checking a job off covers one period: the period `NextDueDate` already points at. If that period is still in the future, the date does not move, so a second check-off in the same week or month does not skip a period. A missed job stays overdue, and one check-off advances it only one week or one month.

## Release number and crew device approval

Farm Jobs shows the version this browser is running at the bottom of every screen, even offline. When online it checks whether a newer release is available without forcing a refresh. Bump the version in `docs/index.html` (including asset versions) and `docs/sw.js` together; the release test checks consistency.

Deploy the updated Apps Script API at the existing endpoint before publishing the updated web app. Device approval uses private Script Properties; it does not need a new sheet, Deere permission, or paid service. Existing name-only crew sign-in continues until an admin turns enforcement on. Admin sign-in stays PIN-based, including the ability to turn crew enforcement off.

1. In **People**, open an active crew member and select **Issue one-time setup code**. Give it directly to that person. The code expires in 30 minutes, works once, and is replaced if you issue another for the same worker.
2. On each phone, desktop browser, or shared shop computer, open the normal crew link, select the worker, and use **Approve this device**. Enter the code and a recognizable device name. For a shared computer, switch with **Not you?**; each worker needs their own approval in that browser.
3. On **People**, enable **Require approved crew devices** once everyone has enrolled their usual devices. The server refuses to enable it until every active crew member has at least one approval. Additional devices and new crew members need a code after this point.
4. To remove a lost or retired device, open its worker in **People**, and select **Revoke**. Revocation blocks that credential and its issued sessions on the next online request. It does not remotely wipe a phone or remove cached jobs while the device is offline.

Approval identifies this app installation or browser profile, not the hardware. A different browser, cleared site data, or a new install may need another code. Use only the regular crew URL so the browser can find the same saved approval. Until enforcement is on, someone with a fresh browser can still use the existing name-only sign-in; use setup mode only during rollout. Never put enrollment codes or device credentials in GitHub or the spreadsheet.

## Section 10 acceptance checks

Run against a test deployment with two crew accounts, two admin accounts, and jobs assigned to each crew member.

1. Pick a crew name and confirm only that worker's jobs are listed, with no PIN prompt. Reload, then use **Not you?** to switch workers. Check names display first name plus last initial.
2. Pick Admin and verify the PIN gate, including a direct visit to Jobs, People, and Lists before sign-in. Use wrong PINs and wait out each delay (1, 2, 4, 8, then 15 minutes). Verify the other admin can still sign in. In People, reject a PIN of the wrong length, reset an admin PIN, and clear the delay. Try the new PIN.
3. On a phone, go into airplane mode and complete a job with a note and photo. Reconnect with the app open. Verify that within 60 seconds the Sheet has the worker name, original timestamp, note, and a link to a file in the sibling Job Photos folder.
4. Complete a weekly job and a monthly job. Verify the next Monday and the first of the next month, respectively, in Chicago time. Retry a completion and verify the date does not advance again.
5. Create a one-time job with a past due date and one due today. Check the former is overdue and the latter is due. Complete both and reload. Both stay out of My jobs and have blank NextDueDate.
6. Run a Deere sync twice on the box. Check for 31 fields and the shop's expected machines and implements, with no duplicates. Edit a display name in Lists before the second sync. Verify it survives and is used in Jobs, My jobs, and job detail. Include a Sheet job with an unresolved tag and verify its raw key stays hidden. Check People and Lists for source names, IDs, serials, and hashes as well.
7. Verify the header, buttons, fonts, logo, icons, manifest colors, and contrast against the Dickson Farm Brand Guide. Add the app to the home screen using iOS Safari and Android Chrome and launch it from the Dickson Farm icon. The repo uses Cloudflare Workers, Apps Script, Sheets, the existing Drive quota, and the existing Deere sync box.
8. For checks 20–24, open each delete dialog, verify the item name, red Delete and Cancel, and cancel first. Delete a worker and a job with history, then verify removal from the Sheet, the app, and pickers. Verify the saved history still shows the names and timestamp. Test reassignment and Unassigned, and verify Inactive keeps the row. Verify self-deletion and deletion of the last active admin are blocked.
9. For checks 25–27, assign a job to A and B. Verify it appears for both and stays off C’s list. Check it off as A and refresh B’s list. Verify the record names A. Delete A and verify another shared job is still assigned to B.
10. For checks 9 and 28, verify Add and Edit each show exactly One-time, Weekly, and Monthly. Try saving One-time with no due date. Set a due date, then verify overdue status and that the job stays completed on reload.

## Unit tests

From the repo root:

```bash
node --test
python3 -m unittest discover -s sync -v
```

`node --test` covers the Chicago recurrence rules (one-time, weekly and monthly dates, overdue jobs, retries, DST edges, and the worker filter), the Deere merge (no duplicate rows on a second run, Notes and other hand-added columns survive, a vanished id is marked `MissingInDeere` and not deleted), and the brand color pairs plus 48 px tap targets. The Python tests cover the config parser, token expiry, and turning Deere's field and equipment JSON into the columns the merge will accept, including following a next-page link and dropping a `notes` field Deere might send.

These tests do not call Apps Script, Deere, or a phone.

## Open items

- The platform base URL is unconfirmed. The default is `https://sandboxapi.deere.com/platform`. Production would be `https://api.deere.com/platform`. Set `DEERE_BASE_URL` when Jon confirms which host answers. No new Deere scopes and no second developer app.
- The equipment list call (`equipmentapi.deere.com`, org `161145`) was not verified against the shop. The parser accepts a list under `values`, `equipment`, `items`, `data`, or `results`, and it unwraps `category` / `type` objects. The first real sync needs a person to confirm the machines and implements showed up.
- The first sync fills `DeereFieldId` when the placeholder name matches exactly. Use section 9's suggested jobs as a starting point when adding your own.
- If Ops Center renamed a field after 30 Nov 2026, the placeholder will not match. The sync adds the new row and leaves the placeholder (it does not delete). Move `Notes` by hand and delete the leftover placeholder on the Fields tab.
- One photo per check-off, because Completions has one `PhotoLink` cell.
- iOS can drop a service worker after the app sits unused. The home-screen icon still opens. Offline check-off needs the app opened once online so the shell and the job list are stored.
- If a photo link asks for a Google sign-in, Drive blocked "anyone with the link" on the Job Photos folder. Share that folder as anyone with the link can view. The completion row still has the link.
- The Deere developer-app keep-alive date in spec section 8 is a calendar item for Jon, not a code change.
- Verify live Apps Script, the Deere inventory, and phone installs on the deployment using the checklist above.

## v1.5 rollout and checks 29–38

Run `setup` on the existing Apps Script project and deploy a new version at its existing API URL before publishing the frontend. Update the checkout on the sync box. Run a sync and check the Equipment tab for the latest `EngineHours` and `EngineHoursAt`. The box makes read-only GET requests to the sandbox engine-hours endpoint using existing `eq1` access. A machine with a successful empty response has no reading. A failed request leaves its previous reading in place.

- **29–32:** Confirm the Today groups and date/location sort, overdue contrast, empty text, and an offline reload. Sign in as admin and try All workers and an individual worker.
- **33–36:** Try creating an hours job without a machine or a positive interval. Verify due-soon and due thresholds against a synced machine. Check off the job, confirm the completion’s hours and the new baseline, and edit the latest completion hours as admin. For a machine without a reading, verify the unavailable label and enter hours manually as admin at check-off.
- **37–38:** Verify the read-only sync locally on the box with existing access, the Workers free plan, and the brand on the Today and hours-job screens.

### v1.6.1 notification rollout

Alerts are opt-in per personal browser, with separate switches under **Settings → Alerts**. My Jobs (Today) no longer shows the controls. The v1.6.2 change is website-only and keeps each device’s existing alert choices. Signing in as a second worker makes that browser ineligible; using Admin and one worker account does not. Older previews with an ambiguous shared flag require an Admin sign-in in that browser and then explicit re-confirmation as the worker. “Not you?” or sign-out stops the old worker's alerts without clearing check-offs. Turning alerts back on requires personal-device confirmation. Revoking an approved browser prevents future dispatches. Alerts show counts only. New assignments wait two minutes after the last assignment (capped at ten minutes to avoid indefinite delay); ordinary edits send nothing. The morning summary is scheduled for 6:30 a.m. America/Chicago and only counts jobs in Due today. Empty mornings and engine-hour or overdue-only warnings do not notify. Allow normal delivery latency. Previously delivered OS notifications cannot be retracted remotely.

Production notification setup is deliberately **not** in the normal website deployment. Configure it only after the release is approved:

1. Deploy the updated Apps Script to the existing web-app URL. It remains inert until the new configuration is present. No spreadsheet migration.
2. Generate a dedicated VAPID keypair and a separate long random dispatch secret. Set Apps Script script properties `ALERT_VAPID_PUBLIC` and `ALERT_DISPATCH_SECRET`. Never copy private credentials into the repo, Sheets, or chat.
3. From `push/`, install locked dependencies (`npm ci`). Deploy the separate `farm-jobs-push` Cloudflare Worker using `push/wrangler.jsonc`, not the existing website's config. Set Worker secrets `APPS_SCRIPT_URL` (existing /exec URL), `ALERT_DISPATCH_SECRET` (same value as Apps Script), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (a contact URL or mailto URI). The Worker has no public route and runs once per minute. No scheduler or account change is made by this PR. Set up a staging copy with separate keys and subscriptions for tests before using production.
4. Publish the website after verifying the backend and Worker in staging. On Android and an iOS Home Screen installation, opt in on one personal device, check allow/deny, group two new assignments into one count-only alert, tap a single job alert, test a due-today summary and a no-due morning, then sign out, switch workers and revoke an approved device. Confirm a known shared browser cannot opt in and that existing offline check-offs survive the update.

Dispatch claims each batch once. If the browser push provider fails, the batch is not resent late and may be missed. This is an optional reminder, not the job record. A provider marking an endpoint gone causes its registration to be removed.

With push dependencies installed, run `node push/verify-worker.mjs` for a local encrypted-dispatch smoke test (no network sends).

### v1.7.1 phone and admin polish

Compact navigation, admin assignee names, faster access to Check off, and collapsible history and device settings. Find Not you? at the bottom of Settings.

### v1.7.0 blocked-job reports

Crew can report **Can’t do it** on an open assigned job. It remains open and keeps its due date; the block is visible to every current assignee. The reporter or an admin can clear it. On reassignment the active block follows the occurrence. Weekly and monthly blocks expire with the Chicago calendar period; engine-hour blocks survive date and hour edits until a new check-off or an explicit clear. No push alert is sent for a blocker.

The app saves reports and clears to the existing offline queue. If another worker already blocked the job, keep the first active reason; preserve the later report in admin history. If a queued report reaches a completed, deleted, superseded or reassigned job, keep its reason in the history without changing the job. The reporter sees the outcome when it syncs. Clearing an old block does not touch a newer block.

For rollout, deploy the updated Apps Script to the existing web app before publishing the frontend. No manual spreadsheet migration is required: the first accepted report creates the private JobBlocks tab. In staging, test online and offline reports, reconnect after another assignee completes the job, restart the app to verify the sync notice persists, clear as reporter or admin, and test a Chicago week rollover and an engine-hour check-off. Do not change the spreadsheet's sharing.

### v1.8.0 admin overview

The admin Jobs screen separates **Now** (active open jobs, with overdue and blocked as subsets) from **Completed** (this week, last week, or a custom inclusive range). The Blocked filter appears only when the blocked-job backend is available. The completion date range uses America/Chicago and does not change the current job counts. Longer lists can be expanded on the page.

For new check-offs after setup, Field and Equipment names are captured at completion; older records use the linked job's current display names when available.

Deploy Apps Script to the existing web app before making the frontend live. Run `setupCompletionOverview` on the bound sheet before publishing; it appends the three completion snapshot columns without changing access or deleting existing data. In staging, test week boundaries, custom dates, expanding longer lists, the Blocked filter, and admin versus crew sign-in.
