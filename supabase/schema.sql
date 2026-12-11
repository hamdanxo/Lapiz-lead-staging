-- Lead Staging: run this once in Supabase > SQL Editor > New query > Run

create extension if not exists pgcrypto;

create table if not exists drafts (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('Mayur','Counter','WhatsApp','Email')),
  status text not null default 'draft' check (status in ('draft','filtered','pushed','deleted')),
  external_id text unique,            -- WhatsApp message id / email message id, stops duplicates
  raw_text text,
  sender text,                        -- phone number or email address it came from
  company text,
  contact_name text,
  phone text,
  email text,
  approx_qty text,
  trn text,
  customer_category text,
  products text[] default '{}',
  salesman_id text,
  salesman_name text,
  notes text,
  parsed boolean not null default false,
  dup_warning text,
  crm_lead_id text,
  push_error text,
  created_by text,
  pushed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  pushed_at timestamptz
);

create index if not exists drafts_status_idx on drafts (status, created_at desc);

create table if not exists settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Only the server (service role key) can touch these tables.
alter table drafts enable row level security;
alter table settings enable row level security;

insert into settings (key, value) values
  ('mayur_numbers', '["971564221423"]'),
  ('keywords', '["need","require","required","want","chahiye","quote","quotation","price","rate","available","stock","delivery","enquiry","inquiry","qty","quantity","bags","bag","kg","ltr","litre","liter","sqm","m2","drum","pail","pcs","carton","box","adhesive","grout","waterproofing","epoxy","primer","sealant","membrane","screed","paint","tools","mapei","kerakoll","weber","dulux","dewalt"]'),
  ('rotation', '{"ids":[],"next":0}')
on conflict (key) do nothing;

-- Update 2026-10-03: TRN column (safe to run again)
alter table drafts add column if not exists trn text;
-- Update 2026-10-03: documents attached to leads (safe to run again)
create table if not exists draft_docs (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references drafts(id) on delete cascade,
  name text not null,
  mime text,
  size integer,
  path text not null unique,
  source text not null default 'upload' check (source in ('email','upload')),
  text text,
  crm_attachment_id text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists draft_docs_draft_idx on draft_docs (draft_id);
alter table draft_docs enable row level security;

-- Private file storage for those documents (only the server can read it).
insert into storage.buckets (id, name, public, file_size_limit)
values ('lead-docs', 'lead-docs', false, 20971520)
on conflict (id) do nothing;

-- Update 2026-12-04: what a lead earned, read from Zoho Books (safe to run again)

-- A copy of every customer in the two Books organisations, refreshed nightly. Nothing is
-- ever written back to Books; this table is read-only as far as Zoho is concerned.
create table if not exists books_contacts (
  org text not null,                  -- 719219457 Dubai and Sharjah, 791250515 Abu Dhabi
  contact_id text not null,
  company_name text,
  phones text[] not null default '{}',   -- as Books has them; matching uses the last 9 digits
  emails text[] not null default '{}',
  extra_phones text[] not null default '{}', -- from the contact persons, filled in later
  extra_emails text[] not null default '{}',
  trn text,                           -- only on the per-contact call, so filled in over time
  salesperson text,                   -- the customer's owner in Books
  books_status text,
  vat_registered boolean not null default false,
  last_modified text,
  detailed_at timestamptz,            -- when the per-contact call was made; null = still to do
  updated_at timestamptz not null default now(),
  primary key (org, contact_id)
);
create index if not exists books_contacts_trn_idx on books_contacts (trn);
create index if not exists books_contacts_todo_idx on books_contacts (detailed_at, vat_registered);
alter table books_contacts enable row level security;

-- Quotes, invoices and credit notes copied for a confirmed lead, from the lead date onwards.
-- Money is always the amount before VAT. Profit is deliberately not stored.
create table if not exists lead_docs (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references drafts(id) on delete cascade,
  org text not null,
  doc_type text not null check (doc_type in ('estimate','invoice','creditnote')),
  doc_id text not null,
  number text,
  doc_date date,
  status text,                        -- void and draft are skipped when counting
  total_before_vat numeric(14,2) not null default 0,
  salesperson text,                   -- who Books invoiced it under
  line_items jsonb not null default '[]',  -- [{ name, quantity, rate }]
  last_modified text,                 -- unchanged since last time = no need to read it again
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (draft_id, doc_type, doc_id)
);
create index if not exists lead_docs_draft_idx on lead_docs (draft_id);
alter table lead_docs enable row level security;

-- Which Books customer a pushed lead belongs to.
alter table drafts add column if not exists books_contact_id text;
alter table drafts add column if not exists books_org text;
alter table drafts add column if not exists books_match_method text;   -- trn | phone | email | name
alter table drafts add column if not exists books_match_status text;   -- suggested | confirmed | no_match
alter table drafts add column if not exists books_match_name text;     -- the Books company name, for the card
alter table drafts add column if not exists books_rejected text[] not null default '{}'; -- "org:id" a person said no to
alter table drafts add column if not exists books_docs_at timestamptz;
alter table drafts add column if not exists books_invoiced_under text;
alter table drafts add column if not exists existing_customer boolean not null default false; -- hidden marker
create index if not exists drafts_books_match_idx on drafts (status, books_match_status);

do $$ begin
  alter table drafts add constraint drafts_books_match_status_chk
    check (books_match_status in ('suggested','confirmed','no_match'));
exception when duplicate_object then null; end $$;

-- How long after a lead a document still counts towards it.
insert into settings (key, value) values ('count_window_days', '180')
on conflict (key) do nothing;

-- Update 2026-12-05: money counts for ever until a person presses Stop counting on a lead.
-- The stop day is inclusive: documents dated up to and including it still count.
alter table drafts add column if not exists books_stopped_on date;
-- Update 2026-10-06: WhatsApp rules (safe to run again)
-- People saved in the staff phone's WhatsApp contacts, synced by Meta (smb_app_state_sync).
-- Messages from them are never saved as leads.
create table if not exists wa_contacts (
  phone text primary key,             -- digits only, e.g. 971501234567
  phone_key text not null,            -- last 9 digits: how UAE numbers are compared
  name text,
  updated_at timestamptz not null default now()
);
create index if not exists wa_contacts_key_idx on wa_contacts (phone_key);
alter table wa_contacts enable row level security;

-- Every WhatsApp message id we have handled, so Meta's retries are never processed twice.
create table if not exists wa_seen (
  id text primary key,
  created_at timestamptz not null default now()
);
alter table wa_seen enable row level security;

-- Update 2026-12-07: old WhatsApp chats (history webhook), saved aside exactly as Meta sends
-- them, once, right after connecting. Nobody keeps a second copy, so this is the only one.
-- They never become leads by themselves.
create table if not exists wa_history (
  id bigserial primary key,
  received_at timestamptz not null default now(),
  phase int,            -- 0 = first day, 1 = up to 90 days back, 2 = 90 to 180 days back
  chunk_order int,
  progress int,         -- 100 = that phase is complete
  threads int not null default 0,
  messages int not null default 0,
  error text,           -- e.g. 2593109 when the phone chose not to share
  payload jsonb not null
);
alter table wa_history enable row level security;

-- Update 2026-12-07: ad spend per month and channel, typed in on the ROI page, to show the
-- return on what was spent. One line per month and channel.
create table if not exists ad_spend (
  id uuid primary key default gen_random_uuid(),
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  channel text not null,
  amount numeric(14,2) not null default 0 check (amount >= 0),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (month, channel)
);
alter table ad_spend enable row level security;

-- Dec 2026: leads brought in from Zoho CRM keep the CRM's own source (Self Research,
-- External Referral, Facebook...), so the source list is no longer fixed.
alter table drafts drop constraint if exists drafts_source_check;
create index if not exists drafts_crm_lead_idx on drafts (crm_lead_id);

-- Leads from the old WhatsApp chats that never reached a salesman, and why (shown on Cold leads).
-- They stay status 'pushed' so Books sync still finds anyone who bought anyway.
alter table drafts add column if not exists cold_reason text;
create index if not exists drafts_cold_idx on drafts (cold_reason) where cold_reason is not null;
