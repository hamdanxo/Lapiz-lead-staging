# Product: what Lead Staging does and why

## The problem

Lapiz Blue (UAE construction chemicals distributor) gets sales leads from several places: emails to Tarun, walk-in customers at the counter, WhatsApp messages from customers, and tips from Mayur (who runs the paints/Dulux division; his paint clients also need construction chemicals). Before this app, leads were typed into Zoho CRM by hand, got lost, or were duplicated.

Lead Staging is one web page where every lead lands as a **draft**. Tarun or Hamdan checks it, fixes anything wrong, picks the salesman, and presses **Push to CRM**. Nothing reaches Zoho CRM without a person looking at it first.

## People

| Who | Role in the app |
|---|---|
| Tarun | Reviews leads every day. Owns the Zoho Mail "Leads" folder the app reads. |
| Hamdan | Builds and maintains the app. Also reviews leads. |
| Adil | Zoho CRM admin. Connected the CRM Self Client. May look at the app occasionally. |
| Mayur | Salesman, paints division. Sends construction-chemicals leads over WhatsApp with the `/lead` tag. Tracked as his own source. |
| Counter staff | Use `/counter` with a PIN to log walk-in customers. They cannot see any leads. |
| Salesmen (CRM users) | Receive the lead in Zoho CRM as its Owner. They never use this app. |

Only Tarun and Hamdan log into the main app. One shared 6-digit code (`APP_PIN`).

## Lead sources

| Source | How it arrives | Status |
|---|---|---|
| **Email** | **Fetch leads** reads the newest 30 emails in Tarun's Zoho Mail "Leads" folder. Body becomes the raw text, attachments are copied in, a TRN is read out of PDFs (trade licence / VAT certificate). | Live |
| **Counter** | Staff fill the form at `/counter` after entering `COUNTER_PIN`. Company, category and "potential" are required; phone must be a UAE number; TRN must be 15 digits. | Live |
| **Mayur** | WhatsApp message to the company number from one of Mayur's numbers (Settings → Mayur's numbers) that contains `/lead` (also `#lead`). Anything else he sends in the next 10 minutes is appended to that lead. His normal chat is never stored. | Going live Oct 2026 via Meta coexistence (Dualhook trial) |
| **WhatsApp** | Message to the company number from anyone else. See the WhatsApp rules below. | Going live Oct 2026 via Meta coexistence (Dualhook trial) |

The company WhatsApp number stays on the staff phone (WhatsApp Business app) and keeps working as before; Meta simply also sends a copy of every incoming message to the app.

### WhatsApp rules (non-Mayur numbers)

1. **Known people are never saved.** Two sources: anyone saved in the staff phone's WhatsApp contacts (Meta syncs them to the app, table `wa_contacts`), and anyone on **Settings → Ignore these numbers**. Mayur's numbers are checked first and always work as above.
2. **Any other number is a potential lead.** Its first message creates one entry, in **Not a lead** (or straight in **New leads** if it already contains a keyword).
3. **One entry per number.** While that number has an open entry (New leads or Not a lead, not pushed or deleted) with a message in the last 7 days, new messages are added to it instead of creating another. The AI pre-fill runs again on the next Fetch.
4. **A keyword promotes it.** When any message from that number contains a keyword from Settings, its entry moves from Not a lead to New leads automatically.
5. Replies the staff send from the phone, old chat history and Meta's retries never create or change entries.

Contact sync detail: Meta only sends the phone's contacts after the partner (Dualhook) triggers the first sync, within 24 hours of connecting; after that, additions and removals arrive on their own. Until the first sync, only the manual ignore list applies.

The source can be changed on a draft (e.g. an email that was really from Mayur).

## What happens to a draft

1. **AI pre-fill (Groq, free).** Fills *only empty fields*: company, contact, phone, email, quantity, category, products, notes, salesman named in the message. Category and products are kept only if they exactly match the CRM picklists. The person still reviews every field.
2. **Salesman assignment**, in this order:
   1. Email already forwarded by Tarun to a salesman (matched by subject in his Sent folder) → that salesman. Re-forwarding to someone else moves it.
   2. A salesman named in the message text.
   3. Round robin over the salesmen ticked in Settings.
   4. Nobody → shown in red, must be picked by hand.
3. **Duplicate warning.** Same phone (last 9 digits) or same company name (ignoring LLC, Trading, etc.) as any draft or pushed lead from the last 7 days → yellow warning. It does not block pushing.
4. **Documents.** Email attachments are copied automatically (skipping tiny inline images). Files can be dropped onto any draft, even after it is pushed; they then go straight to the CRM lead.

## Ready to push

A draft can be pushed when it has **Company, Salesman, Customer Category, at least one Product**, and (if given) a TRN of exactly 15 digits. Missing fields are red and the checkbox is disabled.

Push creates a Zoho CRM Lead with: Company, Last Name (contact or company), Lead Source (the source above), Lead Status "New Lead", Owner (salesman), Approx Quantity, TRN, Customer Category, Products, Mobile, Email, Description (notes + original message). Then it attaches the documents. A failed attachment never undoes the lead; the warning is shown on the card.

## Tabs

- **New leads**: waiting for review. Select all ready → push together.
- **Not a lead**: WhatsApp messages without a keyword, or anything parked there by hand. "It is a lead" if one was real.
- **Sent to CRM**: everything pushed, with "Open in CRM". Shows the Books customer question and what the lead earned (see below). Can be recalled (see below) or removed from the list (the CRM lead is untouched).
- **Reports**: how many leads actually reached the CRM, by period, salesman, brand and source. Read-only.

All three lead lists have a **Newest first / Oldest first** toggle above them. New leads and Not a lead sort by the date the lead came in; Sent to CRM sorts by the date it was sent.

## Reports

Counts **only leads that were pushed to Zoho CRM**, by the date the lead came in (not the date it was pushed; the date sent is shown as a column so both are visible). Leads sitting in New leads, parked in Not a lead, or removed from the list are not counted.

- **Period**: This week (weeks start Monday), This month, Last month, a chosen month, a chosen year, All time, or custom from/to dates (both days included).
- **Dubai time.** A lead that arrives at 00:30 Dubai on 1 October counts in October, even though in UTC it is still 30 September. The dates on screen are Dubai dates too.
- **Filters**: salesman, brand and source, in any combination. Clicking a row in the by-salesman or by-brand table applies it as a filter; clicking the same row again removes it.
- **What it shows**: one total, a table by salesman (count and share %), a table by brand, a table by month with empty months left in so a quiet month is visible, and the matching leads underneath (date in, date sent, company, salesman, brands, source), newest first. The table shows the newest 200; **Export CSV** gives every lead in the filtered period.
- One lead can carry several brands, so the brand counts add up to more than the total. The screen says so.
- A lead whose salesman or brand is missing is grouped as "No salesman" / "No brand" and cannot be clicked as a filter.

## What a lead earned (Zoho Books)

The point of this part is to answer "did that lead turn into money?" without anybody typing anything into a spreadsheet. **Zoho Books is read only** — the app copies out of it every night and never writes, edits or deletes anything there.

Every night at 2am Dubai time the app:

1. Copies all customers from both Books organisations — `719219457` (Dubai and Sharjah) and `791250515` (Abu Dhabi).
2. Tries to match each lead that was **sent to CRM** to one of those customers, best signal first: **same TRN → same phone → same email → a close company name** ("ABC Trading LLC" and "A.B.C Trading" count as the same).
3. For the matches a person has confirmed, copies that customer's quotes, invoices and credit notes dated from the lead date onwards, with their line items (item, quantity, rate).

### The Yes / No question

A match the app found is only a **suggestion**. The lead card in **Sent to CRM** asks "Same customer as X in Books?" with **Yes** and **No**, and says which signal it used.

- **Yes** confirms it. The documents are pulled on the next run (or press **Sync now** in Settings).
- **No** means it is the wrong customer. That customer is remembered as wrong so the same one is never suggested again, and the app looks for a different one the next night.
- **Only confirmed matches count.** A suggestion shows no money.
- A lead that matched nobody is tried again every night, because the customer may only be created in Books later.

### How the money is worked out

- **Revenue before VAT: invoices minus credit notes.** Nothing else. There is deliberately **no profit figure**, even though Books returns one.
- **Quotes are not money.** They are shown separately ("3 quotes worth AED 20,000") and never added to the revenue.
- **Draft and cancelled (void) documents are ignored.**
- **No end date.** A document counts from the day the lead came in, for ever, until someone opens the lead in Sent to CRM and presses **Stop counting** (that day still counts). **Start counting again** undoes it. If the same customer came in as two leads, each invoice counts once, for the newer lead dated on or before it.
- **Ad spend** is typed in on the ROI page per month and channel (Google Ads, Meta, Other). For the period on screen the page shows the spend (a part month gets its share day by day), the return (money earned per AED 1 spent) and ROI % ((money minus spend) divided by spend). Hidden when the page is narrowed to one salesman or source, because spend is company wide.
- **Follow-ups** (sidebar, red number) lists leads that need someone to act: in New leads for more than a day; found in Books and waiting for Yes or No; sent to CRM and matched but no quote after 7 days; a quote 14 days old with nothing invoiced since; sent to CRM 14 days ago and still not a Books customer. Stopped leads are left out.
- **One daily email** at 8:41am Dubai to the addresses in Settings, Daily email: yesterday's new and sent leads, this month's money, and the follow-up lists. Skipped on days with nothing to say. Sent from the connected Zoho Mail inbox, which needs the send permission (reconnect Zoho Mail once).
- **The ROI page** shows, for a period: money earned (by invoice date), leads in and how many bought (by the day the lead came in), money per lead, a salesman scorecard, money by month, by brand (a lead's money split equally between its brands) and by source, and the top leads.
- **The credit always goes to the lead's salesman.** If Books invoiced the work under a different salesperson, the card says "Invoiced under X. The lead still counts for *the lead's salesman*." The money does not move.
- **Existing customers count fully.** If the customer had already bought from Lapiz before the lead arrived, the lead is marked internally as an existing customer, but its revenue is **not** split, shared or reduced. The marker is hidden; it is only there in case the rule changes later.

### What takes a few weeks to warm up

Books only returns a customer's TRN on a one-customer-at-a-time call, and there are thousands of customers, so the app fills those in 250 a night rather than hammering the API. Until a customer's TRN has been read, that lead can still match on phone, email or name — the TRN just is not available as the first choice yet. In practice many Books customers have no TRN filled in at all, so phone and name do most of the work.

A customer who exists in **both** organisations is treated as one customer and the Dubai org is used, so revenue booked in the Abu Dhabi org against the same name is not added in. Worth knowing if a lead looks lower than expected.

## Moving leads between tabs

A lead can be moved one at a time (buttons on the card) or several at once (tick, then the bar above the list):

| From → To | Button | What happens |
|---|---|---|
| New leads → Not a lead | Move to Not a lead | Parks it. Nothing else changes. |
| Not a lead → New leads | It is a lead | Back for review. |
| Sent to CRM → New leads | Recall to New leads | **Recall.** The lead is deleted in Zoho CRM (Zoho keeps it in its Recycle Bin for 60 days), its documents are marked "not in CRM" so the next push re-attaches them, and the card returns to New leads with all its fields so it can be fixed and pushed again as a fresh CRM lead. |
| Sent to CRM → Not a lead | Recall to Not a lead | Same recall, parked instead. |

Recall limits, shown in the confirm dialog:
- Emails Zoho already sent to the salesman when the lead was created cannot be undone.
- Notes the salesman typed on the CRM lead go to the Recycle Bin with it.
- If the salesman already **converted** the lead to a Deal, Zoho refuses to delete it. The app shows the error and leaves the lead in Sent to CRM. Undo the conversion in Zoho first.
- If the lead was already deleted in Zoho by hand, the recall still goes through.

Pushing is never a "move": it always goes through Push to CRM, which checks the required fields.

## Settings (inside the app)

- Zoho CRM connection (Self Client made while logged in as Adil).
- Zoho Mail connection (Self Client made while logged in as Tarun).
- Zoho Books connection, read only (reuses the CRM Self Client's ID and secret).
- Round-robin salesmen.
- WhatsApp keywords.
- Mayur's WhatsApp numbers.
- Stop counting per lead (no global window).
- **Sync now** for the Books copy, with when it last finished and what it did (customers copied, leads matched, documents pulled, problems).

## Business rules worth remembering

- Products `Elevator, Forbo, Innobit, Tiles, Mosaics` exist in the CRM for old leads but are hidden in the app (`HIDDEN_PRODUCTS` in `lib/zoho.js`).
- UAE phone numbers are stored as `+9715XXXXXXXX` / `+9714XXXXXXX`.
- One shared login means "pushed by" always reads "Lead app". Per-person logins are a possible future change, not a current need.
- Nothing fetches automatically; someone presses **Fetch leads**. (A scheduled fetch is a candidate improvement.) The **Books** copy is the one thing that does run on a schedule, nightly at 2am Dubai.
- Zoho Books is **read only, always**. The app has read-only scopes and makes only GET requests. Nothing it does can change a customer, an invoice or anything else in Books.

## Not in scope / dropped

- `MAYUR_PIN` and a separate Mayur form: old idea, dropped. Mayur uses WhatsApp.
- Supabase Auth email/password logins and the `/reset` page: replaced by the shared PIN in October 2026 and removed.

## Layout on laptop and phone

- **Laptop:** sidebar on the left with every page and its count; **Fetch leads** sits top right and only shows on New leads, the one page it changes. Settings and Sign out are at the bottom of the sidebar.
- **Phone:** the pages move to a bar at the bottom of the screen (New, Not lead, Sent, Follow-up, ROI, Reports) with their counts. The gear at the top right opens Settings, and Sign out is at the top of Settings. Filter chips scroll sideways instead of wrapping.
- Phone numbers show as +971 50 123 4567. A lead with no company yet shows the start of its message as its title, so it can be told apart from the others.
- Rows open with a click, a tap, or Enter and Space from the keyboard. Escape closes Settings. **Save settings** stays pinned at the bottom of the Settings panel.
- **Look (Graphite Blue, Dec 2026):** flat dark navy surfaces, thin lines, one Lapiz blue for the main action and the open page, the white Lapiz logo top left, Geist font. No glass blur, glow or background photo. The theme lives in the last block of `app/globals.css`.

## Leads from Zoho CRM, repeats, closed and lifetime value (Dec 2026)

- **All of 2026:** every Zoho CRM lead created from 1 January 2026 is brought in under Sent to CRM, with the CRM owner as salesman and the CRM's own source (Self Research, External Referral, Facebook...). Fetch and the nightly run add new ones; Settings, "Bring in all CRM leads since 1 Jan 2026", redoes the year. Nothing in Zoho is changed.
- **Salesmen's own leads:** Self Research and Cold Call are leads the salesman found himself, so ROI leaves them out unless "Include leads salesmen found themselves" is ticked (or that source is picked).
- **Repeats on Fetch:** a new lead with the same phone, email or company as a lead already in Zoho CRM goes to Not a lead with the note "Already in Zoho CRM: given to X on date", and keeps that salesman. Brought back with "It is a lead", it is not moved again.
- **Existing Books customers:** a new lead from a Books customer stays in New leads, noted "Existing Books customer", and goes to the salesman who looks after that customer in Books (unless Tarun forwarded it to someone by email).
- **Forwarded enquiries:** an old website enquiry forwarded again keeps the date of the original enquiry; a colleague's @lapizblue.com address is never taken as the customer's email; AI only picks a salesman from Sales roles, never a manager named in a signature.
- **Closed:** a lead is Closed as soon as Zoho Books has an invoice for its customer dated on or after the lead day. Matches on the same TRN, phone or email are confirmed by themselves, so this needs no click; a match on the name alone still asks Yes or No.
- **ROI is invoices only:** quotes are shown but never counted. **Lifetime value** is every invoice (less credit notes) from the lead day to today, per lead and per salesman, with days to close, number of invoices, and in how many months the customer bought.

## Leads from old WhatsApp chats

WhatsApp shared about 6 months of old chats when the number was connected (stored in `wa_history`). Settings > "Make leads from old WhatsApp chats" turns them into leads under Sent to CRM (created_by `wa-history`, no CRM lead id, nothing sent to Zoho). Rules, in `lib/wa-history.js`:
- A contact card, a number or a forwarded enquiry we sent into a salesman's chat means that customer was handed to that salesman. Salesmen's numbers are listed in `SALESMEN`.
- A salesman's contact card, or a salesman named in our reply, inside the customer's chat also sets the salesman.
- An unsaved number that asked with a lead keyword is a lead with no salesman. Saved contacts and staff (names with "LB" or "Lapiz") are skipped unless handed over.
- Only messages from 1 January 2026; a customer already in the app (same phone) is not added again.
- AI then fills company, products, quantity and category a few at a time. Closed comes from Books invoices through the normal sync; a chat that mentions an LPO, payment or delivery is noted.

### Cold leads

An old chat lead with no salesman found goes on the Cold leads page (still status `pushed`, with `cold_reason` set, so Books sync still finds anyone who bought anyway and shows "Bought anyway"). Someone asking for a job or selling a service to us is not a lead: left out, and removed (status `deleted`) when the fix runs. For the rest the reason is worked out from the chat: nobody replied, only the automatic reply went out, we replied and the customer went quiet, or the customer wrote last and is still waiting. Each cold lead shows "Asked for": the AI summary once it has read the chat, else the customer's own words (greetings skipped). The AI reads the never-answered ones first. Sent to CRM no longer shows these.
