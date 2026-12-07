# Architecture

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Framework | Next.js 14, App Router, plain JavaScript, React 18 | `jsconfig.json` maps `@/*` to the repo root |
| Hosting | Vercel, region `bom1` (Mumbai) | `vercel.json`. Deploys on every push to `main`. |
| Database | Supabase Postgres | Tables `drafts`, `settings`, `draft_docs`, `books_contacts`, `lead_docs`. RLS on, so only the server (service-role key) can read/write. |
| File storage | Supabase Storage bucket `lead-docs` (private, 20 MB/file) | Browser uploads via signed URLs; downloads via 1-hour signed links |
| CRM | Zoho CRM API v8 | OAuth Self Client, refresh token stored in `settings` |
| Books | Zoho Books API v3, **read only** | Two orgs: `719219457` (Dubai and Sharjah), `791250515` (Abu Dhabi). Rides on the CRM Self Client. Nightly copy only; nothing is ever written to Books. |
| Email | Zoho Mail API | Reads Tarun's "Leads" and "Sent" folders |
| AI | Groq, `llama-3.3-70b-versatile`, JSON mode | Free tier. Only fills blanks. |
| PDF text | `unpdf` | Used for TRN detection and AI input |
| WhatsApp | Meta Cloud API webhooks, delivered via Meta "coexistence" on the company number (partner: Dualhook, $12/mo) | Staff phone keeps the WhatsApp Business app; Meta posts straight to our URL |

## Folder map

```
app/
  layout.js            fonts (Cormorant Garamond + Nunito Sans), backdrop, grain
  globals.css          all styling; dark theme, classes: card, pill, chip, alert, drawer…
  page.js              the main app (client component): tabs, DraftCard, Docs, Reports, CountTable, Settings, ConnectBox
  login/page.js        6-digit code form → POST /api/login
  counter/page.js      PIN gate + walk-in lead form (client-side validation mirrors the API)
  api/
    login/route.js     check APP_PIN, set signed cookie; 10 wrong tries per IP = 15 min lock (stored in settings)
    logout/route.js    clear cookie
    meta/route.js      salesmen + picklists (15 min cache) + which Zoho connections exist
    drafts/route.js    GET list by status (+counts +docs +money, ?sort=new|old); PATCH edit fields / delete / move (incl. recall) / remove_sent / books_match
    reports/route.js   GET counts of pushed leads by period/salesman/brand/source, or ?format=csv
    books-sync/route.js GET = the nightly cron run (needs CRON_SECRET) or the state; POST = "Sync now"
    fetch/route.js     POST → lib/drafts.runFetch()
    push/route.js      POST {ids} → create CRM leads + attach docs
    docs/route.js      GET links; POST upload-url / register / sync; DELETE file
    settings/route.js  GET/POST rotation, keywords, mayur_numbers
    connect/route.js   POST Zoho Self Client code → refresh token
    counter/route.js   GET ?pin → users+categories; POST → insert Counter draft
    whatsapp/route.js  GET Meta verification; POST Meta webhook → classify → insert
lib/
  auth.js      requireUser() for API routes (reads cookie), json() helper
  session.js   HMAC-signed cookie token; works in Edge middleware and Node routes
  pin.js       timing-safe PIN compare with a 1.5 s delay on failure
  db.js        Supabase service-role client; getSetting/setSetting on the settings table
  text.js      pure helpers: phone/TRN/company normalisation (`phone9` is the phone match key), keyword match, WhatsApp classify, round robin, HTML strip, forward detection, TRN finder. Unit-tested.
  zoho.js      OAuth token refresh (`token(kind)`, exported for Books), CRM users/picklists (cached), create lead, attach file, Mail folder/message/attachment reads
  groq.js      parseLead(): prompt + JSON parse + picklist validation
  drafts.js    insertDraft (round robin + dedupe on external_id), moveDraft (tab moves + CRM recall), fetchEmail, enrichPending (AI), flagDuplicates, salesmanNames, runFetch
  docs.js      storage paths, extractText (PDF/txt), storeDoc, registerUpload, saveEmailDocs, trnFromDocs, pushDocsToCrm, docsWithLinks
  whatsapp.js  webhookAuthorized() (signature or URL key, fail closed), planMessage() (the WhatsApp rules), parseStateSync() (contacts), messageText(). Unit-tested.
  reports.js   pure period maths in Dubai time (periodRange, monthsInRange, monthKey, dayKey), summarise(), toCsv(). Unit-tested.
  roi.js       pure money logic: the two org ids, matching keys (trnKey/phone9/emailKey/nameKey), buildIndex + matchLead, what counts (inWindow/countableDocs: from the lead day, no end unless the lead is stopped), assignDocs() (each document counts once, for the newest lead of that customer on or before its date), revenue(), leadMoney(), invoicedUnder(), roiSummary() for the ROI page. Unit-tested.
  followups.js pure follow-up rules (waiting, check, no_quote, quote_open, not_found) and their labels. Unit-tested.
  daily.js     builds and sends the one daily email (buildDaily, sendDaily) via zoho.mailSend.
  roi-data.js  reads confirmed leads and their lead_docs and runs assignDocs; used by the lead cards (moneyFor) and /api/roi (allMoney).
  books.js     Zoho Books reads only, with a per-org pacer (90 calls/minute): contactsPage, contactDetail, docList, docDetail, hadInvoiceBefore
  books-sync.js the nightly job: four stages (contacts → match → docs → trn) with a time budget and a saved cursor; answerMatch() for the Yes/No on the card
  supabase-browser.js  anon client, used only for uploadToSignedUrl
middleware.js  redirects to /login unless the cookie is valid; /login, /counter, /api/* and images are public
supabase/schema.sql    full schema, idempotent, run in Supabase SQL Editor
tests/*.test.mjs       node:test, no network
public/lapiz-logo-white.svg
docs/                  this folder
SETUP.md               first-time setup for a new environment
```

## Data model

### `drafts`
One row per lead. Key columns:
- `source` ∈ Mayur | Counter | WhatsApp | Email
- `status` ∈ draft | filtered | pushed | deleted
- `external_id` unique: `email:<messageId>`, `wa:<messageId>`, `counter:<uuid>`. Upsert with `ignoreDuplicates` makes re-fetching safe.
- `raw_text` the original message (max 20 000 chars). Email format: `Subject: …\nFrom: …\nForwarded to: <name>\n\n<body>`. The "Forwarded to" line is how the app remembers a lead was already forwarded.
- Lead fields: `company, contact_name, phone, email, approx_qty, trn, customer_category, products text[], salesman_id, salesman_name, notes`
- Bookkeeping: `parsed` (AI done), `dup_warning`, `crm_lead_id`, `push_error` (also used for non-fatal notes), `created_by`, `pushed_by`, `pushed_at`
- Books link (pushed leads only): `books_contact_id`, `books_org`, `books_match_method` ∈ trn | phone | email | name, `books_match_status` ∈ suggested | confirmed | no_match, `books_match_name` (the Books company name, so the card needs no join), `books_rejected` (`"org:id"` values a person answered No to, so the same wrong customer is not suggested again), `books_docs_at` (last document refresh), `books_invoiced_under`, `existing_customer` (hidden marker)

### `settings` (key → jsonb)
| key | value |
|---|---|
| `rotation` | `{ ids: [salesmanId…], next: n }` |
| `keywords` | `["need", …]` |
| `mayur_numbers` | `["9715…"]` digits only |
| `ignore_numbers` | `["9715…"]` digits only; WhatsApp senders never saved |
| `zoho_crm`, `zoho_mail`, `zoho_books` | `{ client_id, client_secret, refresh_token, access_token, expires_at, account_id?, folder_id?, sent_folder_id? }` |
| `report_emails` | `["a@b.com"]` who gets the daily email |
| `daily_email_last` | `{ at, sent, to?, error?, reason? }` the last daily run, shown in Settings |
| `books_docs_since` | when the last "what changed in Books" check started; the next pass asks from there |
| `books_sync` | the nightly job's cursor and figures: `{ stage, org_i, page, started_at, counts, errors, last: { at, counts, errors } }`. `last` is the finished pass (what Settings shows); the rest is the pass still running. |
| `crm_cache` | `{ at, users, customerCategories, products }` 15-min cache |
| `login_fail:<ip>` | `{ n, at }` lockout counter |

### `wa_contacts`
The staff phone's WhatsApp contacts, synced by Meta (`smb_app_state_sync`). `phone` digits (PK), `phone_key` = last 9 digits (indexed; how UAE numbers are compared), `name`, `updated_at`. A sender found here is never saved.

### `wa_seen`
Every WhatsApp message id handled (`id` PK). Inserted first with `ignoreDuplicates`; zero rows back = Meta retry, skip. If the table is missing the code falls back to the `external_id` check.

### `draft_docs`
`draft_id → drafts.id` (cascade), `name, mime, size, path` (storage key `<draftId>/<ts>-<rand>-<safeName>`), `source` ∈ email | upload, `text` (extracted, ≤20 000 chars), `crm_attachment_id` (set once sent; `'sent'` if Zoho returned no id).

### `books_contacts`
A copy of every customer in both Books orgs, primary key `(org, contact_id)`. `company_name`, `phones`/`emails` (as Books has them), `extra_phones`/`extra_emails` (from the contact persons), `trn`, `salesperson` (the customer's owner in Books), `vat_registered`, `last_modified`, `detailed_at` (null = the per-contact call still to be made).

**Why two stages:** the Books contacts *list* does not return the TRN or the owner — only `GET /contacts/{id}` does, one call per customer. There are thousands of customers, so those two fields are back-filled 250 a night (`detailed_at` marks who is done) instead of blocking everything else. Matching therefore works on phone, email and name from the first night and gains TRN accuracy over the following weeks. A TRN is also picked up free whenever a document is read, because every invoice carries the customer's `tax_reg_no`.

### `lead_docs`
`draft_id → drafts.id` (cascade), `org`, `doc_type` ∈ estimate | invoice | creditnote, `doc_id`, `number`, `doc_date`, `status`, `total_before_vat`, `salesperson`, `line_items` jsonb (`[{ name, quantity, rate }]`), `last_modified`. Unique on `(draft_id, doc_type, doc_id)`.

`total_before_vat` is the document's `sub_total` minus any org-level `discount_total`. **No profit figure is stored**, even though the Books API returns one.

## Request flows

### Login
`/login` → `POST /api/login {pin}` → `pinOk(pin,'APP_PIN')` → cookie `lead_session = <exp>.<hmac>` for 30 days. HMAC key = `APP_PIN + SUPABASE_SERVICE_ROLE_KEY`, so changing the PIN logs everyone out. `middleware.js` checks the cookie for pages; every API route checks it via `requireUser()`.

### Fetch leads (`POST /api/fetch` → `runFetch`)
1. `crmUsers({fresh:true})`, `crmMeta()` — salesmen and picklists.
2. `fetchEmail(users)`: list 30 newest Leads-folder messages; skip ones already in `drafts`; read body (HTML → text); check Sent folder for a forward (`forwardedSalesman`); `insertDraft`; copy attachments (`saveEmailDocs`), find TRN (`trnFromDocs`). Then re-check open email drafts for forwards made after fetching.
3. `enrichPending(users, meta)`: up to 15 unparsed drafts → Groq → fill blanks only; normalise phone; salesman named in text wins unless already forwarded. On Groq error, `parsed` stays false and is retried next time.
4. `flagDuplicates()` over the last 7 days.
5. `salesmanNames(users)` fills `salesman_name` from ids.
Each step reports separately; UI shows `Fetched: N new emails, M pre-filled by AI. Problems: …`.

### Push (`POST /api/push {ids}`)
For each id: atomically `update status='pushed' where status='draft'` (claims the row; a double click can't create two leads) → validate required fields (revert to draft if missing) → `crmCreateLead` → save `crm_lead_id` → `pushDocsToCrm` (per-file errors go into `push_error` as a warning) → on CRM error revert to draft and store the message.

### Move / recall (`PATCH /api/drafts {action:'move', ids, to}`)
`to` ∈ draft | filtered. For each id `moveDraft(id, to)` (`lib/drafts.js`): `canMove(status, to)` (`lib/text.js`) allows draft↔filtered and pushed→draft/filtered only. From `pushed` it first calls `crmDeleteLead(crm_lead_id)` (`lib/zoho.js`, `DELETE /crm/v8/Leads/{id}`; "already gone" counts as success, anything else such as a converted lead aborts with Zoho's message), then nulls `draft_docs.crm_attachment_id` for the draft. The final update is `.eq('status', <old status>)` so a concurrent move becomes a no-op reported as an error. Clears `crm_lead_id, pushed_at, pushed_by, push_error`. Returns `{ results: [{ id, ok, error }] }`. `action:'restore'` is kept as an alias for move-to-draft.

### Documents
- Upload: browser asks `POST /api/docs {action:'upload-url'}` → signed upload URL → browser uploads directly to Storage → `POST {action:'register'}` → server downloads it, extracts text, inserts `draft_docs`, runs `trnFromDocs`; if the draft is already pushed, sends the file to CRM immediately.
- Listing: `GET /api/drafts` returns docs with 1-hour signed URLs in the same response as the drafts.

### Reports (`GET /api/reports`)
Counts only leads with `status = 'pushed'`, by `created_at` (the day the lead came in). Query: `period` ∈ week | month | last_month | pick_month | pick_year | all | custom, plus `month=YYYY-MM`, `year=YYYY`, `from`/`to` (`YYYY-MM-DD`, the `to` day is included), and the filters `salesman` (`salesman_name`), `brand` (a value in the `products` array), `source`. Filters combine (AND).

`periodRange()` (`lib/reports.js`, pure, tested) turns the picker into a half-open range `[from, to)` of ISO instants. **All grouping is Dubai time**: the UAE is UTC+4 all year with no daylight saving, so the code shifts by exactly four hours instead of using a timezone library. Weeks start Monday. A bad date returns 400 with a plain sentence.

The route reads the matching leads in pages of 1000 (narrow columns only, `drafts_status_idx` covers it) and counts them in `summarise()`: one total, by salesman (count + share %), by brand (a lead with three brands counts in all three, so brand counts can exceed the total), and by month with empty months filled in so a gap is visible. It returns the newest 200 leads for the table on screen; `?format=csv` returns every matching lead as CSV (UTF-8 BOM for Excel, dates as `YYYY-MM-DD` Dubai). Nothing is counted in the browser.

### What a lead earned (`/api/books-sync`, nightly)

`vercel.json` runs `GET /api/books-sync` at `0 22 * * *` (Vercel crons are UTC, so 22:00 UTC = **2am Dubai**). Vercel sends `Authorization: Bearer $CRON_SECRET`; without a matching secret the GET falls back to `requireUser()` and only returns the state, so an unauthenticated caller can never start a run. `POST` is the "Sync now" button.

A Vercel function is capped at 60 s, so `runBooksSync()` works to a **50-second budget** and saves a cursor in `settings.books_sync`. It runs four stages in order, each one reporting its own errors and handing over so a broken stage never hides the rest:

1. **contacts** — `GET /contacts?contact_type=customer` in pages of 200 for each org, upserted into `books_contacts`.
2. **match** — every pushed lead with no match, or `no_match` from last time, is matched by `matchLead()`: **TRN, then phone, then email, then a close company name**. A hit is stored as `suggested`; nothing found is `no_match` and is retried the next night. A `books_rejected` entry is skipped.
3. **docs** — part one: a lead just confirmed (`books_docs_at` empty) gets its whole history copied once: estimates, invoices and credit notes dated from the lead day (`date_start`), then `GET /{type}/{id}` for the amount before VAT and the lines; `hadInvoiceBefore()` sets `existing_customer`. Part two: for each org and document type, ONE list call with `last_modified_time` since `books_docs_since` (paged), and only rows whose customer is a confirmed lead's are read in detail and saved. So the nightly cost is a few calls per org however many leads exist. Money counts with no end date, which is why this matters.
4. **trn** — 250 per-contact calls, VAT-registered first, filling `trn` and `salesperson`.

One pass ends at stage `done` and is recorded as `last`; the next night starts a fresh pass. If a pass does not finish inside the budget it simply carries on the next night, and "Sync now" calls the route up to ten times in a row to push a pass through immediately.

**Rate limit:** `lib/books.js` paces every call per org with a sliding one-minute window of 90 (the limit is 100), and retries a 429 twice after 20 s. Every Books request is a GET — nothing in the app can create, change or delete anything in Books.

**Counting rules** (`lib/roi.js`, pure and tested):
- Money is **revenue before VAT: invoices minus credit notes.** Quotes are shown separately and never added in. No profit.
- `void` and `draft` documents are skipped. Lapiz invoices commonly sit in status `approved`, so the test is a deny-list, not an allow-list.
- A document counts from the lead day with no end date. A person can press **Stop counting** on a lead (`drafts.books_stopped_on`, inclusive); later documents then do not count. If one customer came in as several leads, each document counts once, for the newest of those leads dated on or before it. The lead day comes from `dayKey(created_at)` in Dubai time; Books dates are plain calendar days in the same timezone, so they are compared as days and never turned into instants.
- The credit always belongs to the **lead's** salesman. If Books invoiced it under somebody else, the card says "Invoiced under X" and the money does not move.
- Existing customers count **fully**: nothing is split or scaled.
- The same customer often exists in both orgs. Candidates sharing a normalised name are treated as one customer and the Dubai org is picked; two genuinely different companies behind one phone number are left for a person (that signal is skipped and the next one is tried).

### WhatsApp (`/api/whatsapp`, Meta Cloud API format)
`GET` answers Meta's verification (`hub.verify_token` = `WHATSAPP_VERIFY_TOKEN`). `POST` must pass `webhookAuthorized()` (`lib/whatsapp.js`): if `WHATSAPP_APP_SECRET` is set, `x-hub-signature-256` must match; otherwise the `?key=` in the URL must equal `WHATSAPP_WEBHOOK_KEY`; with neither set every post is rejected (401). `changes[].field === 'smb_app_state_sync'` → `parseStateSync()` → upsert/delete `wa_contacts`. `field === 'messages'` is processed; `smb_message_echoes` (staff replies) and `history` are skipped. For each message: `firstTime(id)` (wa_seen) → `messageText(m)` → look up `isKnown(from)` (wa_contacts by last 9 digits) and `openEntry(from)` (WhatsApp draft/filtered with `updated_at` in the last 7 days) → `planMessage()` (`lib/whatsapp.js`, pure, tested): Mayur rules first; known/ignored → nothing; existing entry → append text, `parsed=false`, and `status='draft'` if the text has a keyword; else insert filtered/draft. `external_id = wa:<message id>` is a second guard against duplicates. Always returns 200 fast so Meta doesn't retry.

Why the URL key: Meta signs webhooks with the secret of the app that holds the subscription. Through a coexistence partner that is the partner's app, so the signature usually can't be checked by us; the registered URL (query string included) is the shared secret instead.

### Counter (`/counter`)
`GET /api/counter?pin=` returns salesmen and categories after `COUNTER_PIN` check. `POST` validates (UAE phone, 15-digit TRN, category must exist in CRM) and inserts a Counter draft with round-robin salesman if none picked.

## Zoho integration details

- Two Self Clients: **CRM** created by Adil (admin), **Mail** created by Tarun. Scopes are in `CRM_SCOPES` / `MAIL_SCOPES` in `lib/zoho.js` and shown in Settings.
- `connect(kind, …)` swaps the 10-minute grant code for a refresh token and stores it in `settings.zoho_<kind>`. Reconnecting with only a new code reuses the saved client id/secret.
- `token(kind)` refreshes the access token when it is within 60 s of expiry.
- Picklists come from the Leads layout `ZOHO_LEAD_LAYOUT_ID` (layout-specific values), falling back to module fields. Cached 15 min in memory and in `settings.crm_cache`.
- CRM endpoints used: `/crm/v8/users`, `/crm/v8/settings/layouts/{id}?module=Leads`, `/crm/v8/settings/fields?module=Leads`, `POST /crm/v8/Leads` (with `trigger:['workflow']` and `Layout`), `POST /crm/v8/Leads/{id}/Attachments` (multipart), `DELETE /crm/v8/Leads/{id}` (recall; needs `leads.ALL`, already in scope).
- Mail endpoints: `/api/accounts`, `/api/accounts/{id}/folders`, `/api/accounts/{id}/messages/view?folderId=…`, `/messages/{id}/content`, `/messages/{id}/attachmentinfo`, `/messages/{id}/attachments/{attId}`.
- "Open in CRM" link uses the hardcoded org URL in `app/page.js` (`CRM_LEAD_URL`).

## Environment variables (Vercel → Settings → Environment Variables)

| Name | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon key, used only for signed-URL uploads from the browser |
| `SUPABASE_SERVICE_ROLE_KEY` | server-only; all DB/storage access. Never in the browser. |
| `APP_PIN` | 6-digit login code for Tarun and Hamdan |
| `COUNTER_PIN` | PIN for counter staff |
| `GROQ_API_KEY`, `GROQ_MODEL` | AI pre-fill (model defaults to `llama-3.3-70b-versatile`) |
| `ZOHO_ACCOUNTS_URL`, `ZOHO_API_URL`, `ZOHO_MAIL_URL` | default to the .com data centre |
| `ZOHO_LEAD_LAYOUT_ID` | Leads layout whose picklists the app uses |
| `WHATSAPP_VERIFY_TOKEN` | Any long random string; Meta's GET handshake must present it |
| `WHATSAPP_WEBHOOK_KEY` | Long random string that must appear as `?key=` in the webhook URL registered with Meta/Dualhook |
| `WHATSAPP_APP_SECRET` | Optional. Only if a signing secret for `x-hub-signature-256` is available; then it takes precedence over the key |
| `CRON_SECRET` | Long random string. Vercel sends it as a bearer token on the nightly `/api/books-sync` run; without it set, the cron cannot start a run |

Zoho client ids/secrets and refresh tokens are **not** env vars; they are stored in the `settings` table by the Connect flow.

## Security model, in short

- Everything data-related runs server-side with the service-role key; the browser never talks to the tables.
- Pages are gated by middleware; APIs by `requireUser()`. Public: `/login`, `/counter`, `/api/login`, `/api/counter`, `/api/whatsapp`, images.
- PIN compares are timing-safe with a 1.5 s delay on failure; the main login also locks per IP after 10 failures.
- WhatsApp webhook fails closed: no secret/key configured means nothing is accepted.
- Known gaps: counter PIN has no lockout; one shared login (no per-person audit).

## Limits and timeouts

- `/api/fetch`, `/api/push`, `/api/docs`, `/api/books-sync` set `maxDuration = 60` (Vercel function limit); `/api/reports` sets 30.
- Books sync: a 50-second budget per run, 90 calls per minute per org, 250 per-contact calls and 40 leads' documents per run.
- Reports read at most 25 000 pushed leads per request (25 pages of 1000) and show the newest 200 in the table; the CSV has them all.
- Fetch reads 30 newest emails and 200 sent emails; AI handles 15 drafts per run.
- Files: 20 MB each (CRM limit). Text extraction capped at 20 000 chars; AI sees 3 000 chars of message + 3 000 of documents.
