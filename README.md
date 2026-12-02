# Farm Worker Jobs

A phone checklist for the Dickson Farm crew. Each worker signs in with a PIN, sees the weekly and monthly jobs assigned to them, and can check one off with a note and a photo while out of signal. Jon edits jobs and people in the app or straight in the Google Sheet. A script on the existing Linux box pulls fields and equipment from John Deere.

Nothing in this repo costs money. Do not register a new Deere app, and do not copy tokens or client secrets into the Sheet, Apps Script, or git.

## Why the phone app is not served by Apps Script

An Apps Script web app does not load as the top window. `script.google.com` redirects, and the page runs inside a cross-origin frame on `script.googleusercontent.com`. A service worker cannot register through that redirect (`The script resource is behind a redirect`), and you cannot attach a web app manifest to Google's top-level page. iOS Add to Home Screen and Android install both need the manifest, the service worker, and the page on an origin you control.

So this repo splits the work:

- `docs/` is a static PWA (manifest, service worker, icons, the screens, IndexedDB queue). Host it on **GitHub Pages** from this public repo. Pages is free. No other host.
- `apps-script/` is the bound script. Deploy it as a web app that answers JSON. The phone posts with `Content-Type: text/plain` so the browser does not send a CORS preflight (Apps Script does not answer OPTIONS). The script runs as Jon and reads and writes the Sheet and the Job Photos folder.
- `sync/` runs on the Linux box, where the Deere token already lives. Apps Script cannot use that token or Deere's localhost redirect.

Open the Pages URL on the phone, not the `/exec` URL. The `/exec` URL is only the API. Visiting it in a browser shows a one-line note.

## Layout

| Path | What it is |
| --- | --- |
| `apps-script/` | Bound Apps Script project, pushed with clasp |
| `docs/` | The PWA GitHub Pages serves |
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

   - Tabs, in order: Workers, Fields, Equipment, Jobs, Completions, Settings. Headers are exactly the names in spec section 4. Hand-added columns on Fields and Equipment are `Notes` and `DisplayName`.
   - Fields has the 31 Ops Center names from spec section 9, including `Plot` and `---`. Deere ids are blank until the first sync. No extra names.
   - Equipment has headers only. No invented machines.
   - Jobs and Workers are empty. The spec's starter-job list was blank, so none are seeded.
   - Job Photos is a folder next to the spreadsheet (same Drive parent).
   - Running `setup` again does not duplicate the fields.

8. On the Workers tab, add Jon and the crew. The columns are plain text, so a PIN keeps any leading zeros. Role is `admin` or `worker` (a foreman who should edit jobs is an admin). Active is `TRUE` or `FALSE`. PINs are exactly 6 digits and must be unique among Active workers. The app rejects any other length.

   | WorkerID | Name | PIN | Role | Active |
   | --- | --- | --- | --- | --- |
   | w_jon | Jon Dickson | a real 6-digit PIN | admin | TRUE |

   Keep at least one active admin. The first admin has to be typed on this tab. After that, an admin can add people in the app.

   After this build is deployed, hash the plain PINs once from the box. It is safe to run twice. The action is `migratePins`. It writes `salt:sha256` into `PinHash`, copies any saved delay into `FailedCount` and `LockedUntil`, then deletes the `PIN` column.

   ```bash
   FARM_JOBS_API_URL='https://script.google.com/macros/s/DEPLOYMENT_ID/exec' \
   FARM_JOBS_SYNC_SECRET='the same value as SYNC_SECRET' \
   python3 sync/deere_sync.py --migrate-pins
   ```

9. Put the `/exec` URL in `docs/config.js`:

   ```js
   window.FARM_JOBS_API_URL = "https://script.google.com/macros/s/DEPLOYMENT_ID/exec";
   ```

   Commit and push that file. Do not put `SYNC_SECRET` in it. The URL is not a secret (the PIN and the sync secret are what protect the data), but the site is public, so use PINs that are not used anywhere else.

10. On GitHub, open **Settings → Pages → Deploy from a branch**. Branch `main`, folder **`/docs`**, Save. The site is `https://<owner>.github.io/<repo>/`. Wait until Pages says it is published, then open that URL. You should get the PIN screen, not the "Almost ready" note.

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

    The sync matches Fields on `DeereFieldId` and, the first time, on the exact placeholder name. It matches Equipment on `DeereEquipmentId`. It writes only Deere columns (`Name`, `Archived`, `LastSyncedAt`, and on equipment also `PrincipalId`, `Category`, `Type`). `Notes`, `DisplayName`, and any other column you add stay as you left them. A row that disappears from Deere is kept and its `Archived` cell becomes `MissingInDeere`. An empty Deere list is refused when the sheet already has Deere ids, so a bad response cannot stamp every row missing.

## Phone use

Open the Pages URL in the phone browser while you have a signal, sign in, and let My jobs load once. That stores the app and the job list on the phone. Check-off, note, and photo are saved in IndexedDB and sent when the browser is back online. The page tries immediately on reconnect, again when you bring the app to the front, and every 15 seconds while it is open. One photo per check-off (the sheet has one `PhotoLink` cell). The phone shrinks it to about 2000 px on the long edge and 3 MB or less before upload. The file goes in Job Photos and the link is stored on the completion.

A weekly job is Monday 00:00 through Sunday, America/Chicago. A monthly job is the calendar month. Checking a job off covers one period: the period `NextDueDate` already points at. If that period is still in the future, the date does not move, so a second check-off in the same week or month does not skip a period. A missed job stays overdue, and one check-off advances it only one week or one month.

## Manual test for each acceptance check

Use two workers, both Active, with different PINs. Give each at least one active job for this week and one for this month (Jobs tab, or the admin screen). Set `NextDueDate` to this week's Monday (`YYYY-MM-DD`) for weekly jobs and to the 1st of this month for monthly jobs. The phone's date and time should be right.

1. **A worker sees only their jobs.** On the phone, pick worker A’s name, then enter A’s PIN. My jobs lists A’s weekly jobs under This week and A’s monthly jobs under This month, including overdue ones, and does not list B’s jobs. Sign out, tap **Not you?**, pick B, and enter B’s PIN. Only B’s jobs show. The server uses the worker id from that sign-in, not a worker id the phone invents.

2. **A check-off made in airplane mode reaches Completions within a minute of reconnecting.** On the phone, open the Pages app while online so My jobs has loaded. Turn on airplane mode and leave the app open. Open one of the jobs, type a note, attach a photo, and tap **Check off**. You should see "Saved on this phone" and an offline line. Confirm the Sheet has no new Completions row yet. Turn airplane mode off and stay in the app (or bring it back to the front). Within a minute the Completions tab has that row: the job, the worker, the note, a timestamp, and a photo link. If the phone killed the page, open the app again after the signal is back. The queued check-off is still on the phone and sends on open.

3. **The photo is in Job Photos and the link is on the row.** Open the Drive folder Job Photos. The new jpeg is there. Open `PhotoLink` from the Completions row. It is that file. The phone resized it before upload (long edge about 2000 px, file 3 MB or less).

4. **A weekly job is due next week, and not again this week.** Check the weekly job off while online (or use the row from check 2). It leaves This week. On the Jobs tab, `NextDueDate` is the Monday after the week that contained the check-off (Chicago). It does not show under This week again. A second check-off in that same week, if you still have the row in the queue, does not move `NextDueDate` out another week. The unit tests cover the Monday boundary, including daylight-saving weeks.

5. **A monthly job is due on the 1st of the next month.** Check off the monthly job. It leaves This month. `NextDueDate` is the 1st of next month. It is not listed again this month. A second check-off later this month does not move it to the month after next.

6. **Deere sync fills Fields and Equipment.** On the box, with the env vars from the deploy steps, run `python3 sync/deere_sync.py --once`. Fields has the 31 Ops Center fields. Placeholder rows gain a `DeereFieldId` where the name matches exactly, and `LastSyncedAt` is set. Equipment has the org's machines and implements (this call has not been confirmed against the shop yet; see Open items). Settings shows `LastDeereSyncAt`, status `OK`, and counts. In the app, as an admin, Lists shows the same rows.

7. **Running the sync again does not duplicate rows.** Run `--once` a second time. The Fields row count stays the same and each `DeereFieldId` appears once. The Equipment row count stays the same and each `DeereEquipmentId` appears once.

8. **A hand-typed Notes value survives.** On a Fields row and an Equipment row, type something in `Notes` and in `DisplayName`. Run `--once` again. Those two cells are unchanged. `LastSyncedAt` (a Deere column) does change. Adding another column by hand, to the right of the headers, is also left alone. Do the same on a Jobs row, a Workers row, and a Completions row (an extra column, or a formula). Save that record from the app. The extra column and the formula are still there.

9. **Lists are read-only, and job edits show up from the app and from the Sheet.** Sign in as an admin. Open Lists. You can read fields and equipment, and you can tap **Sync from Deere**. There is no text box for those rows. The button only sets Settings `SyncRequested` to `TRUE`. It does not call Deere itself. Within a minute, if the poll cron is running, the box syncs and clears the flag. Edit a job in the app (title, weekly or monthly, field tag, equipment tag, assignee, active). Reload. The Jobs tab shows the edit. Change the title in the Jobs tab. In the app, tap Refresh. The new title shows.

10. **The app installs on the home screen.** On an iPhone, open the Pages URL in Safari, Share, **Add to Home Screen**. Open it from the icon. It launches without the Safari toolbar (the manifest says `standalone`, and the Apple web-app tag is set). On Android, open the Pages URL in Chrome, menu, **Install app** or **Add to Home screen**. Open it from the icon. It launches as its own app. Both need the Pages URL, not the `/exec` URL.

11. **Nothing paid was added.** The running pieces are the Google account Jon already has (Sheet, Apps Script, Drive), GitHub Pages on this public repo, the Linux box that was already there, and the Deere app and token that were already on that box. There is no app-store listing, no new Deere developer app, and no paid host or paid API.

12. **The header shows the Dickson Farm logo.** On the phone, the header mark is the full-color transparent logo, 72 px tall (at least 48). There is clear space around it of at least 8% of that height before the worker name or the nav. It is not stretched or recolored.

13. **Colors match the brand guide.** The header is #0B391D with white text. Primary buttons (Sign in, Check off, Save, Sync from Deere) are #2F6B2B with a white label; while pressed they may turn #0B391D. The page is white and the body text is #030303. Gold #FBC604 is only the header rule and the left edge of a due job, never text on white.

14. **Type matches the brand guide.** Headings are Barlow Condensed 600 or 700. Body text, labels, and buttons are Barlow 400, 500, or 600, loaded from the Google Fonts URL in the brand guide. If that file does not load, headings fall back to Arial Narrow or Helvetica Neue Condensed, and body text to Segoe UI, Roboto, Helvetica Neue, or Arial.

15. **The home-screen icon is the Dickson Farm seal.** On an iPhone, Add to Home Screen uses the 180 px apple-touch icon. On Android, the manifest icons are the 192 and 512 seals, plus the maskable 512 with purpose maskable. They replace the old green check.

16. **Manifest colors.** `theme_color` is #0B391D and `background_color` is #FFFFFF. The theme-color meta tag is #0B391D. Android browser chrome uses that green.

17. **Contrast and tap size.** Text pairings meet WCAG AA. `node --test` runs `test/test_brand.js`, which checks the pairs in `docs/styles.css`. Buttons, nav links, job cards, and fields are at least 48 px tall. On the phone, Sign in, Check off, and the nav links are easy to hit with a thumb.

18. **A wrong PIN slows only that worker.** Pick worker A and enter a wrong PIN. The app says to wait about 1 minute. After that, a second wrong PIN waits about 2 minutes, then 4, then 8, then 15 minutes, and it stays at 15. While A is waiting, pick worker B and enter B’s correct PIN. B signs in right away.

19. **A PIN must be 6 digits.** As an admin, add or edit a person and try a PIN that is not exactly 6 digits. The app rejects it. A 6-digit PIN saves.

20. **An admin can reset a PIN and clear a lock.** After worker A is waiting from check 18, sign in as an admin, open that person, and tap **Clear lock**. A can try a PIN again immediately. Set a new 6-digit PIN for A. A signs in with the new PIN, and the old one does not work.

## Unit tests

From the repo root:

```bash
node --test
python3 -m unittest discover -s sync -v
```

`node --test` covers the Chicago recurrence rules (acceptance checks 4 and 5, overdue, a second completion in the same period, DST edges, the worker filter), the Deere merge (no duplicate rows on a second run, Notes and other hand-added columns survive, a vanished id is marked `MissingInDeere` and not deleted), and the brand color pairs plus 48 px tap targets (check 17). The Python tests cover the config parser, token expiry, and turning Deere's field and equipment JSON into the columns the merge will accept, including following a next-page link and dropping a `notes` field Deere might send.

These tests do not call Apps Script, Deere, or a phone.

## Open items

- The platform base URL is unconfirmed. The default is `https://sandboxapi.deere.com/platform`. Production would be `https://api.deere.com/platform`. Set `DEERE_BASE_URL` when Jon confirms which host answers. No new Deere scopes and no second developer app.
- The equipment list call (`equipmentapi.deere.com`, org `161145`) was not verified against the shop. The parser accepts a list under `values`, `equipment`, `items`, `data`, or `results`, and it unwraps `category` / `type` objects. The first real sync needs a person to confirm the machines and implements showed up.
- Spec section 9's starter jobs were blank, so no jobs are seeded. The example field UUIDs in that section are not written into the Sheet. The first sync fills `DeereFieldId` when the name matches exactly.
- If Ops Center renamed a field after 30 Nov 2026, the placeholder will not match. The sync adds the new row and leaves the placeholder (it does not delete). Move `Notes` by hand and delete the leftover placeholder on the Fields tab.
- One photo per check-off, because Completions has one `PhotoLink` cell.
- GitHub Pages is not turned on by the code. Jon turns it on (free) in the repo settings, folder `/docs`.
- iOS can drop a service worker after the app sits unused. The home-screen icon still opens. Offline check-off needs the app opened once online so the shell and the job list are stored.
- If a photo link asks for a Google sign-in, Drive blocked "anyone with the link" on the Job Photos folder. Share that folder as anyone with the link can view. The completion row still has the link.
- The Deere developer-app keep-alive date in spec section 8 is a calendar item for Jon, not a code change.
- Live Apps Script, live Deere, and physical phones were not run from this workspace. The unit tests were. A local browser check of the PWA shell, service worker, offline reload, PIN screen, offline queue, and the read-only Lists screen was run against a fake API, not against the Sheet.
