'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabaseBrowser } from '@/lib/supabase-browser';
import { askedFor } from '@/lib/text';

const CRM_LEAD_URL = 'https://crm.zoho.com/crm/org719219149/tab/Leads/';
const TABS = [
  { key: 'draft', label: 'New leads', short: 'New', icon: 'inbox', title: 'New leads', sub: 'Tap a lead to check it. Push it to Zoho CRM when it says Ready.' },
  { key: 'filtered', label: 'Not a lead', short: 'Not lead', icon: 'filter', title: 'Not a lead', sub: 'Messages that did not look like a lead. Tap "It is a lead" if one was real.' },
  { key: 'pushed', label: 'Sent to CRM', short: 'Sent', icon: 'send', title: 'Sent to CRM', sub: 'Leads already in Zoho CRM, and the money each one has made in Books.' },
  { key: 'cold', label: 'Cold leads', short: 'Cold', icon: 'cold', title: 'Cold leads', sub: 'Old WhatsApp enquiries that never reached a salesman, and why. Tap one to read the chat.' },
  { key: 'followups', label: 'Follow-ups', short: 'Follow', icon: 'bell', title: 'Follow-ups', sub: 'Leads that need someone to act, oldest first.' },
  { key: 'roi', label: 'ROI', short: 'ROI', icon: 'money', title: 'Return on leads', sub: 'Money each salesman made from the leads we gave them.' },
  { key: 'reports', label: 'Reports', short: 'Reports', icon: 'chart', title: 'Reports', sub: 'How many leads went to CRM, by period, salesman, brand and source.' },
];

// Phone numbers are saved as digits only (971501234567); show them the way people read them.
function showPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('971')) return `+971 ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  return p ? (String(p).startsWith('+') ? p : `+${d}`) : '';
}
const SOURCES = ['Mayur', 'WhatsApp', 'Email', 'Counter'];
const PERIODS = [
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'pick_month', label: 'Pick a month' },
  { key: 'pick_year', label: 'Pick a year' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom dates' },
];

function missing(d) {
  const m = [];
  if (!d.company) m.push('company');
  if (!d.salesman_id) m.push('salesman_id');
  if (!d.customer_category) m.push('customer_category');
  if (!d.products || !d.products.length) m.push('products');
  return m;
}

// A whole row opens and closes its details by click, tap, Enter or Space.
function rowProps(toggle, open) {
  return {
    onClick: toggle, role: 'button', tabIndex: 0, 'aria-expanded': open,
    onKeyDown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); toggle(); } },
  };
}

function when(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

// Reports are counted in Dubai time, so the dates on screen are shown in Dubai time too.
function dubaiDay(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('en-GB', { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', year: 'numeric' });
}

// Today in Dubai as 2026-10-13, which is what the month and date boxes expect.
function dubaiToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
}

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (r.status === 401) { window.location.href = '/login'; throw new Error('Signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

export default function Home() {
  const [tab, setTab] = useState('draft');
  const [drafts, setDrafts] = useState([]);
  const [counts, setCounts] = useState({});
  const [meta, setMeta] = useState({ users: [], customerCategories: [], products: [], connected: {}, errors: [] });
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [docsBy, setDocsBy] = useState({});
  const [money, setMoney] = useState({}); // what each sent lead has earned, counted on the server
  const [sort, setSort] = useState('new'); // newest or oldest first in the three lead lists
  const [source, setSource] = useState('all'); // filter chips above the list, on screen only
  const [loaded, setLoaded] = useState(false); // so "All caught up" never shows while still loading
  const [followCount, setFollowCount] = useState(0); // red number next to Follow-ups in the sidebar

  const groupDocs = (docs) => {
    const by = {};
    for (const doc of docs || []) (by[doc.draft_id] = by[doc.draft_id] || []).push(doc);
    return by;
  };

  // Leads, counts and their files come back in one request. Reports has its own route.
  const load = useCallback(async (t = tab) => {
    if (t === 'reports' || t === 'roi' || t === 'followups') return;
    const j = await api(`/api/drafts?status=${t}&sort=${sort}`);
    setDrafts(j.drafts || []);
    setCounts(j.counts || {});
    setDocsBy(groupDocs(j.docs));
    setMoney(j.money || {});
    setLoaded(true);
  }, [tab, sort]);

  const loadMeta = useCallback(async (fresh = false) => {
    try { setMeta(await api(`/api/meta${fresh ? '?fresh=1' : ''}`)); } catch (e) { setNotice({ bad: true, text: e.message }); }
  }, []);

  useEffect(() => { loadMeta(); }, [loadMeta]);
  useEffect(() => {
    api('/api/followups').then((j) => setFollowCount(Object.keys(j.labels || {}).reduce((t, k) => t + (j[k] || []).length, 0))).catch(() => {});
  }, [counts]);

  useEffect(() => { setSelected(new Set()); setSource('all'); setLoaded(false); load(tab).catch((e) => setNotice({ bad: true, text: e.message })); }, [tab, load]);

  const salesmen = useMemo(() => {
    const reps = meta.users.filter((u) => u.role === 'Sales Rep');
    const rest = meta.users.filter((u) => u.role !== 'Sales Rep');
    return [...reps, ...rest];
  }, [meta.users]);

  async function fetchLeads() {
    setBusy('fetch'); setNotice(null);
    try {
      const r = await api('/api/fetch', { method: 'POST' });
      await load('draft'); setTab('draft');
      const parts = [];
      if (r.email !== null) parts.push(`${r.email} new email${r.email === 1 ? '' : 's'}`);
      parts.push(`${r.parsed} pre-filled by AI`);
      if (r.crm) parts.push(`${r.crm} new from Zoho CRM`);
      if (r.repeats && r.repeats.inCrm) parts.push(`${r.repeats.inCrm} already in CRM, moved to Not a lead`);
      if (r.repeats && r.repeats.inBooks) parts.push(`${r.repeats.inBooks} existing Books customer${r.repeats.inBooks === 1 ? '' : 's'}, given to their salesman`);
      setNotice({ bad: r.errors.length > 0, text: `Fetched: ${parts.join(', ')}.${r.errors.length ? ' Problems: ' + r.errors.join(' | ') : ''}` });
    } catch (e) { setNotice({ bad: true, text: e.message }); }
    setBusy('');
  }

  function patchLocal(id, fields) {
    setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...fields } : d)));
  }

  async function save(id, fields) {
    patchLocal(id, fields);
    try { await api('/api/drafts', { method: 'PATCH', body: JSON.stringify({ id, fields }) }); }
    catch (e) { setNotice({ bad: true, text: `Not saved: ${e.message}` }); }
  }

  async function setStatus(id, action) {
    const before = drafts;
    setDrafts((ds) => ds.filter((d) => d.id !== id)); // gone from the screen straight away
    try {
      await api('/api/drafts', { method: 'PATCH', body: JSON.stringify({ id, action }) });
      load().catch(() => {});
    } catch (e) { setDrafts(before); setNotice({ bad: true, text: e.message }); }
  }

  // Move leads to another tab. From Sent to CRM this is a recall: the CRM lead is deleted too.
  async function move(ids, to, confirmText) {
    if (!ids.length) return;
    if (confirmText && !confirm(confirmText)) return;
    const before = drafts;
    setDrafts((ds) => ds.filter((d) => !ids.includes(d.id)));
    setSelected(new Set());
    try {
      const { results } = await api('/api/drafts', { method: 'PATCH', body: JSON.stringify({ action: 'move', ids, to }) });
      const ok = results.filter((r) => r.ok).length;
      const bad = results.filter((r) => !r.ok);
      await load();
      const where = to === 'draft' ? 'New leads' : 'Not a lead';
      setNotice({
        bad: bad.length > 0,
        text: `${ok} moved to ${where}.${bad.length ? ` ${bad.length} not moved: ${bad.map((b) => b.error).join(' | ')}` : ''}`,
      });
    } catch (e) { setDrafts(before); setNotice({ bad: true, text: e.message }); }
  }

  const recallText = (n, name) =>
    `Recall ${n === 1 ? `"${name}"` : `${n} leads`}? This deletes ${n === 1 ? 'the lead' : 'them'} from Zoho CRM (Zoho keeps deleted leads in its Recycle Bin for 60 days) and brings ${n === 1 ? 'it' : 'them'} back here so you can fix it and push again. Emails Zoho already sent to the salesman cannot be undone.`;

  async function push(ids) {
    if (!ids.length) return;
    setBusy('push'); setNotice(null);
    try {
      const { results } = await api('/api/push', { method: 'POST', body: JSON.stringify({ ids }) });
      const ok = results.filter((r) => r.ok).length;
      const bad = results.filter((r) => !r.ok);
      await load();
      setSelected(new Set());
      setNotice({
        bad: bad.length > 0,
        text: `${ok} sent to Zoho CRM.${bad.length ? ` ${bad.length} not sent: ${bad.map((b) => b.error).join(' | ')}` : ''}`,
      });
    } catch (e) { setNotice({ bad: true, text: e.message }); }
    setBusy('');
  }

  async function removeSent(ids) {
    if (!ids.length) return;
    if (!confirm(`Remove ${ids.length} lead${ids.length > 1 ? 's' : ''} from this list? They stay in Zoho CRM.`)) return;
    const before = drafts;
    setDrafts((ds) => ds.filter((d) => !ids.includes(d.id)));
    setSelected(new Set());
    try {
      const r = await api('/api/drafts', { method: 'PATCH', body: JSON.stringify({ action: 'remove_sent', ids }) });
      setNotice({ bad: false, text: `${r.removed} removed from the list. They are still in Zoho CRM.` });
      load().catch(() => {});
    } catch (e) { setDrafts(before); setNotice({ bad: true, text: e.message }); }
  }

  const closeSettings = useCallback(() => { setShowSettings(false); loadMeta(true); }, [loadMeta]);

  async function signOut() {
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    window.location.href = '/login';
  }

  const ready = drafts.filter((d) => !missing(d).length);
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const shown = source === 'all' ? drafts : drafts.filter((d) => d.source === source);
  const sourcesHere = SOURCES.filter((s) => drafts.some((d) => d.source === s));
  const current = TABS.find((t) => t.key === tab) || TABS[0];

  return (
    <>
    <div className="shell">
      <aside className="side">
        <div className="side-brand"><img src="/lapiz-logo-white.svg" alt="Lapiz Blue" className="logo" /></div>
        <nav className="side-nav">
          {TABS.map((t) => (
            <button key={t.key} className={`side-item ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)} aria-label={t.label} aria-current={tab === t.key ? 'page' : undefined}>
              <span className="side-icon"><Icon name={t.icon} /></span>
              <span className="side-label">{t.label}</span>
              <span className="side-short" aria-hidden="true">{t.short}</span>
              {t.key === 'followups' ? (followCount ? <span className="side-count alarm">{followCount}</span> : null)
                : t.key !== 'reports' && t.key !== 'roi' && counts[t.key] ? <span className="side-count">{counts[t.key]}</span> : null}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <button className="side-item" onClick={() => setShowSettings(true)}>
            <span className="side-icon"><Icon name="settings" /></span><span className="side-label">Settings</span>
          </button>
          <button className="side-item" onClick={signOut}>
            <span className="side-icon"><Icon name="logout" /></span><span className="side-label">Sign out</span>
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="crumbs"><span>Lead Staging</span><span className="crumb-sep">/</span><span className="crumb-on">{current.label}</span></div>
          <img src="/lapiz-logo-white.svg" alt="Lapiz Blue" className="logo top-logo" />
          <div className="top-right">
            <span className="today-pill"><Icon name="calendar" /> {new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short' })}</span>
            {tab === 'draft' && (
              <button className="btn primary glow" onClick={fetchLeads} disabled={!!busy} title="Check the Leads email folder and let AI fill in new leads">
                {busy === 'fetch' ? 'Fetching…' : 'Fetch leads'}
              </button>
            )}
            <button className="icon-btn top-only-phone" onClick={() => setShowSettings(true)} aria-label="Settings"><Icon name="settings" /></button>
          </div>
        </header>

        {(meta.connected.crm === false || meta.connected.mail === false) && (
          <div className="alert warn">
            {meta.connected.crm === false && 'Zoho CRM is not connected yet. '}
            {meta.connected.mail === false && 'Zoho Mail is not connected yet. '}
            <button className="link" onClick={() => setShowSettings(true)}>Open Settings to connect</button>
          </div>
        )}
        {notice && <div className={`alert ${notice.bad ? 'bad' : 'good'}`}>{notice.text}<button className="x" onClick={() => setNotice(null)}>×</button></div>}

        <div className={`content ${['reports', 'roi', 'followups'].includes(tab) ? 'wide' : ''}`}>
          <section className="col-main">
            <div className="hero">
              <h1><span className="grad">{current.title}</span></h1>
              <p className="muted">{current.sub}</p>
            </div>

            {tab === 'followups' ? (
              <Followups onCount={setFollowCount} />
            ) : tab === 'roi' ? (
              <Roi />
            ) : tab === 'reports' ? (
              <Reports meta={meta} onNotice={setNotice} />
            ) : (
              <>
                <div className="toolbar">
                  <div className="filters">
                    <button className={`fchip ${source === 'all' ? 'on' : ''}`} onClick={() => setSource('all')}><span className="fdot all" />All {drafts.length}</button>
                    {sourcesHere.map((s) => (
                      <button key={s} className={`fchip ${source === s ? 'on' : ''}`} onClick={() => setSource(s)}>
                        <span className={`fdot ${s}`} />{s} {drafts.filter((d) => d.source === s).length}
                      </button>
                    ))}
                  </div>
                  <div className="filters">
                    {tab === 'draft' && ready.length > 0 && !selected.size && (
                      <button className="fchip icon" onClick={() => setSelected(new Set(ready.map((d) => d.id)))}>Select all ready ({ready.length})</button>
                    )}
                    <button className="fchip icon" title="Change the order" onClick={() => setSort(sort === 'new' ? 'old' : 'new')}>
                      <Icon name="sort" /> {sort === 'new' ? 'Newest first' : 'Oldest first'}
                    </button>
                  </div>
                </div>

                {tab === 'draft' && selected.size > 0 && (
                  <div className="bulk">
                    <label className="check">
                      <input type="checkbox"
                        checked={ready.length > 0 && ready.every((d) => selected.has(d.id))}
                        onChange={(e) => setSelected(e.target.checked ? new Set(ready.map((d) => d.id)) : new Set())} />
                      Select all ready ({ready.length})
                    </label>
                    <button className="btn primary" disabled={!selected.size || !!busy} onClick={() => push([...selected])}>
                      {busy === 'push' ? 'Sending…' : `Push ${selected.size || ''} to CRM`}
                    </button>
                  </div>
                )}

                {tab === 'pushed' && selected.size > 0 && (
                  <div className="bulk">
                    <label className="check">
                      <input type="checkbox"
                        checked={drafts.length > 0 && drafts.every((d) => selected.has(d.id))}
                        onChange={(e) => setSelected(e.target.checked ? new Set(drafts.map((d) => d.id)) : new Set())} />
                      Select all ({drafts.length})
                    </label>
                    <span className="bulk-btns">
                      <button className="btn" disabled={!selected.size} onClick={() => move([...selected], 'draft', recallText(selected.size))}>
                        {`Recall ${selected.size || ''} to New leads`}
                      </button>
                      <button className="btn danger" disabled={!selected.size} onClick={() => removeSent([...selected])}>
                        {`Remove ${selected.size || ''} from list`}
                      </button>
                    </span>
                  </div>
                )}

                <section className="list">
                  {!loaded && <div className="loading">Loading…</div>}
                  {loaded && shown.length === 0 && <div className="empty">{tab === 'draft' ? 'No drafts waiting. Press Fetch leads to check for new ones.' : 'Nothing here.'}</div>}
                  {shown.map((d) =>
                    tab === 'draft' ? (
                      <DraftCard key={d.id} d={d} meta={meta} salesmen={salesmen}
                        selected={selected.has(d.id)} onToggle={() => toggle(d.id)}
                        onLocal={(f) => patchLocal(d.id, f)} onSave={(f) => save(d.id, f)}
                        onDelete={() => confirm('Delete this draft? It will not go to CRM.') && setStatus(d.id, 'delete')}
                        onFilter={() => move([d.id], 'filtered')}
                        onPush={() => push([d.id])} busy={!!busy}
                        docs={docsBy[d.id] || []} onDocs={() => load()} onNotice={setNotice} />
                    ) : tab === 'filtered' ? (
                      <FilteredRow key={d.id} d={d} onMove={() => move([d.id], 'draft')} />
                    ) : tab === 'cold' ? (
                      <ColdRow key={d.id} d={d} money={money[d.id]} />
                    ) : (
                      <SentCard key={d.id} d={d} money={money[d.id]}
                        selected={selected.has(d.id)} onToggle={() => toggle(d.id)}
                        docs={docsBy[d.id] || []} onDocs={() => load()} onNotice={setNotice}
                        onRecall={(to) => move([d.id], to, recallText(1, d.company))} />
                    )
                  )}
                </section>
              </>
            )}
          </section>

          {!['reports', 'roi', 'followups'].includes(tab) && (
            <aside className="col-side">
              <SideSummary tab={tab} counts={counts} drafts={drafts} ready={ready.length} money={money} />
              <SideActivity drafts={drafts} tab={tab} />
            </aside>
          )}
        </div>
      </div>

    </div>
    {/* outside the glass frame: its blur would pin the drawer to the frame instead of the screen */}
    {showSettings && <Settings meta={meta} salesmen={salesmen} onClose={closeSettings} />}
    </>
  );
}

// A message that did not look like a lead: who sent it and the start of what they said.
// Click to read all of it; one button sends it to New leads if it was real after all.
function FilteredRow({ d, onMove }) {
  const [open, setOpen] = useState(false);
  const who = d.contact_name || (d.sender ? (d.source === 'Email' ? d.sender : showPhone(d.sender)) : 'Unknown sender');
  const first = String(d.raw_text || '').replace(/\s+/g, ' ').trim();
  return (
    <div className={`card lead ${open ? 'open' : ''}`}>
      <div className="row" {...rowProps(() => setOpen(!open), open)}>
        <div className="row-main">
          <div className="row-title">{d.company || who}</div>
          <div className="row-sub"><span className={`sdot ${d.source}`} />{d.source} · {first.slice(0, 90) || 'No text'}</div>
          {d.dup_warning && <div className="row-note">{d.dup_warning}</div>}
        </div>
        <div className="row-right">
          <span className="row-time">{when(d.updated_at || d.created_at)}</span>
          <button className="btn sm" onClick={(e) => { e.stopPropagation(); onMove(); }}>It is a lead</button>
          <span className="chev" aria-hidden="true">{open ? '−' : '+'}</span>
        </div>
      </div>
      {open && <div className="row-body"><pre className="raw">{d.raw_text}</pre></div>}
    </div>
  );
}

// An old WhatsApp enquiry nobody handed to a salesman: who, the reason, and the chat when opened.
// "Bought anyway" shows when Books has invoiced them since.
function ColdRow({ d, money }) {
  const [open, setOpen] = useState(false);
  const who = d.company || d.contact_name || showPhone(d.phone) || 'Unknown';
  // The AI's one-line summary once it has read the chat, else the customer's own words.
  const ai = d.notes ? String(d.notes).split('; ').filter((x) => !/^Old WhatsApp chat|^chat mentions/.test(x)).join('; ') : '';
  const asked = ai || askedFor(d.raw_text) || 'Only a greeting, nothing asked yet';
  return (
    <div className={`card lead ${open ? 'open' : ''}`}>
      <div className="row" {...rowProps(() => setOpen(!open), open)}>
        <div className="row-main">
          <div className="row-title">{who}</div>
          <div className="row-sub"><span className={`sdot ${d.source}`} />{showPhone(d.phone)}{d.products && d.products.length ? ` · ${d.products.join(', ')}` : ''}</div>
          <div className="row-ask"><b>Asked for:</b> {asked}</div>
          <div className="row-note">{d.cold_reason}</div>
        </div>
        <div className="row-right">
          {money && money.invoices > 0 && <span className="status ok" title="Zoho Books has invoiced this customer since the enquiry">Bought anyway {aed(money.revenue)}</span>}
          <span className="row-time">{when(d.created_at)}</span>
          <span className="chev" aria-hidden="true">{open ? '−' : '+'}</span>
        </div>
      </div>
      {open && <div className="row-body"><pre className="raw">{d.raw_text}</pre></div>}
    </div>
  );
}

// Small line icons for the sidebar and buttons, drawn here so no icon library is needed.
function Icon({ name }) {
  const p = {
    inbox: <><path d="M3 13h5l2 3h4l2-3h5" /><path d="M5 5h14l2 8v6H3v-6z" /></>,
    filter: <path d="M3 5h18l-7 8v6l-4-2v-4z" />,
    send: <><path d="M21 3 10 14" /><path d="M21 3l-7 18-4-7-7-4z" /></>,
    chart: <><path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>,
    logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" /></>,
    calendar: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
    sort: <><path d="M7 4v16M3 16l4 4 4-4" /><path d="M17 20V4M13 8l4-4 4 4" /></>,
    money: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
    cold: <><path d="M12 2v20M4.9 6l14.2 12M19.1 6 4.9 18" /></>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></>,
  }[name];
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{p}</svg>;
}

// The top right card: what needs doing on this tab, in three numbers.
function SideSummary({ tab, counts, drafts, ready, money }) {
  const today = dubaiToday();
  const inToday = drafts.filter((d) => new Date(d.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }) === today).length;
  let title, rows;
  if (tab === 'draft') {
    title = 'Waiting for you';
    rows = [['New leads', counts.draft || 0], ['Ready to push', ready], ['Missing info', drafts.length - ready], ['Came in today', inToday]];
  } else if (tab === 'pushed') {
    const vals = Object.values(money || {});
    const total = vals.reduce((t, m) => t + Number(m.revenue || 0), 0);
    const ask = drafts.filter((d) => d.books_match_status === 'suggested').length;
    title = 'Sent to CRM';
    rows = [['Leads sent', counts.pushed || 0], ['Matched in Books', drafts.filter((d) => d.books_match_status === 'confirmed').length], ['Waiting for Yes or No', ask]];
    return (
      <div className="widget hero-widget">
        <div className="w-head"><span>{title}</span></div>
        <div className="w-big">{aed(total)}</div>
        <div className="muted small">earned before VAT from the leads on this page</div>
        <ul className="w-rows">{rows.map(([k, v]) => <li key={k}><span>{k}</span><b>{v}</b></li>)}</ul>
      </div>
    );
  } else if (tab === 'cold') {
    const by = {};
    for (const d of drafts) by[d.cold_reason] = (by[d.cold_reason] || 0) + 1;
    title = `Cold leads: ${counts.cold || 0}`;
    rows = Object.entries(by).sort((a, b) => b[1] - a[1]);
  } else {
    title = 'Not a lead';
    rows = [['Messages here', counts.filtered || 0], ['Came in today', inToday]];
  }
  return (
    <div className="widget hero-widget">
      <div className="w-head"><span>{title}</span></div>
      <ul className="w-rows">{rows.map(([k, v]) => <li key={k}><span>{k}</span><b>{v}</b></li>)}</ul>
    </div>
  );
}

// Leads on this tab per day for the last 7 days, as small bars.
function SideActivity({ drafts, tab }) {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000);
    days.push({ key: dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }), label: dt.toLocaleDateString('en-GB', { timeZone: 'Asia/Dubai', weekday: 'short' }).slice(0, 2), n: 0 });
  }
  const field = tab === 'pushed' ? 'pushed_at' : 'created_at';
  for (const d of drafts) {
    const k = d[field] && new Date(d[field]).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
    const day = days.find((x) => x.key === k);
    if (day) day.n++;
  }
  const max = Math.max(1, ...days.map((d) => d.n));
  const total = days.reduce((t, d) => t + d.n, 0);
  return (
    <div className="widget">
      <div className="w-head"><span>Last 7 days</span><span className="muted small">{total} lead{total === 1 ? '' : 's'}</span></div>
      <div className="w-bars">
        {days.map((d) => (
          <div key={d.key} className="w-bar" title={`${d.n} on ${d.key}`}>
            <div className="w-fill" style={{ height: `${Math.max(4, (d.n / max) * 100)}%`, opacity: d.n ? 1 : 0.25 }} />
            <span>{d.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DraftCard({ d, meta, salesmen, selected, onToggle, onLocal, onSave, onDelete, onFilter, onPush, busy, docs, onDocs, onNotice }) {
  const [open, setOpen] = useState(false); // the original message
  const [expanded, setExpanded] = useState(false); // the full form; closed rows keep the list short
  const gaps = missing(d);
  const text = (k, label, props = {}) => (
    <label className={gaps.includes(k) ? 'need' : ''}>{label}
      <input value={d[k] || ''} onChange={(e) => onLocal({ [k]: e.target.value })} onBlur={(e) => onSave({ [k]: e.target.value.trim() || null })} {...props} />
    </label>
  );
  const toggleProduct = (p) => {
    const cur = d.products || [];
    onSave({ products: cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p] });
  };
  const userName = (id) => (salesmen.find((u) => u.id === id) || {}).name || null;

  const fieldName = { company: 'company', salesman_id: 'salesman', customer_category: 'category', products: 'products' };
  const who = [d.contact_name, d.phone ? showPhone(d.phone) : d.email || (d.sender && d.source !== 'Counter' ? (d.source === 'Email' ? d.sender : showPhone(d.sender)) : null)].filter(Boolean).join(' · ');
  const snippet = String(d.raw_text || '').replace(/^\/lead\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 70);

  return (
    <div className={`card lead ${selected ? 'picked' : ''} ${expanded ? 'open' : ''}`}>
      <div className="row" {...rowProps(() => setExpanded(!expanded), expanded)}>
        <input type="checkbox" checked={selected} disabled={gaps.length > 0} onClick={(e) => e.stopPropagation()} onChange={onToggle} title={gaps.length ? 'Fill the missing fields first' : 'Select'} />
        <div className="row-main">
          <div className={`row-title ${d.company ? '' : 'faint'}`}>{d.company || (snippet ? `“${snippet}${snippet.length >= 70 ? '…' : ''}”` : 'No company yet')}</div>
          <div className="row-sub">
            <span className={`sdot ${d.source}`} />{d.source}
            {who && <> · {who}</>}
            {d.salesman_name && <> · → {d.salesman_name}</>}
          </div>
        </div>
        <div className="row-right">
          {gaps.length
            ? <span className="status bad" title={`Missing: ${gaps.map((g) => fieldName[g]).join(', ')}`}>{gaps.length} missing</span>
            : <span className="status ok">Ready</span>}
          <span className="row-time">{when(d.created_at)}</span>
          {!gaps.length && !expanded && (
            <button className="btn primary sm" disabled={busy} onClick={(e) => { e.stopPropagation(); onPush(); }}>Push</button>
          )}
          <span className="chev" aria-hidden="true">{expanded ? '−' : '+'}</span>
        </div>
      </div>

      {expanded && (
        <div className="row-body">
          {d.dup_warning && <div className="alert warn small">{d.dup_warning}</div>}
          {d.push_error && <div className="alert bad small">{d.push_error}</div>}
          {!d.parsed && d.raw_text && <div className="alert warn small">AI has not read this one yet.</div>}

          <div className="grid">
            {text('company', 'Company *')}
            <label className={gaps.includes('salesman_id') ? 'need' : ''}>Salesman *
              <select value={d.salesman_id || ''} onChange={(e) => onSave({ salesman_id: e.target.value || null, salesman_name: userName(e.target.value) })}>
                <option value="">Pick a salesman</option>
                {salesmen.map((u) => <option key={u.id} value={u.id}>{u.name}{u.role && u.role !== 'Sales Rep' ? ` (${u.role})` : ''}</option>)}
              </select>
            </label>
            <label className={gaps.includes('customer_category') ? 'need' : ''}>Customer category *
              <select value={d.customer_category || ''} onChange={(e) => onSave({ customer_category: e.target.value || null })}>
                <option value="">Pick a category</option>
                {meta.customerCategories.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>Source
              <select value={d.source} onChange={(e) => onSave({ source: e.target.value })}>
                {['Mayur', 'WhatsApp', 'Email', 'Counter'].map((x) => <option key={x}>{x}</option>)}
              </select>
            </label>
            {text('contact_name', 'Contact person')}
            {text('phone', 'Phone')}
            {text('email', 'Email', { type: 'email' })}
            {text('trn', 'TRN', { inputMode: 'numeric', maxLength: 15 })}
            {text('approx_qty', 'Approx quantity')}
            {text('notes', 'Notes')}
          </div>

          <div className={`products ${gaps.includes('products') ? 'need' : ''}`}>
            <span className="label">Products *</span>
            <div className="chips">
              {meta.products.map((p) => (
                <button type="button" key={p} className={`chip ${(d.products || []).includes(p) ? 'on' : ''}`} onClick={() => toggleProduct(p)}>{p}</button>
              ))}
              {!meta.products.length && <span className="muted">Connect Zoho CRM to load products</span>}
            </div>
          </div>

          <Docs d={d} docs={docs} onDocs={onDocs} onNotice={onNotice} />

          {d.raw_text && (
            <div className="raw-wrap">
              <button className="link small" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} original message</button>
              {open && <pre className="raw">{d.raw_text}</pre>}
            </div>
          )}

          <div className="row-end">
            <button className="btn ghost" onClick={onFilter}>Not a lead</button>
            <button className="btn ghost danger" onClick={onDelete}>Delete</button>
            <button className="btn primary" disabled={gaps.length > 0 || busy} onClick={onPush}>
              {gaps.length ? `Fill ${gaps.length} more` : 'Push to CRM'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const aed = (n) => `AED ${Number(n || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const METHOD = { trn: 'same TRN', phone: 'same phone', email: 'same email', name: 'a close name match' };

// A lead already sent to CRM: its files, what it earned in Zoho Books, and the one question
// a person has to answer — is this the same customer Books has?
function SentCard({ d, money, selected, onToggle, docs, onDocs, onNotice, onRecall }) {
  const [asking, setAsking] = useState(false);

  async function answer(yes) {
    setAsking(true);
    try {
      await api('/api/drafts', { method: 'PATCH', body: JSON.stringify({ id: d.id, action: 'books_match', yes }) });
      onNotice({ bad: false, text: yes ? 'Matched. The invoices will be pulled in tonight, or press Sync now in Settings.' : 'Noted, not the same customer. It will look for a different one tonight.' });
      onDocs();
    } catch (e) { onNotice({ bad: true, text: e.message }); }
    setAsking(false);
  }

  const [expanded, setExpanded] = useState(false);

  async function stop(yes) {
    if (yes && !confirm(`Stop counting money for ${d.company}? Invoices up to today still count. Anything Books invoices after today will not be added to this lead. You can start again later.`)) return;
    setAsking(true);
    try {
      await api('/api/drafts', { method: 'PATCH', body: JSON.stringify({ id: d.id, action: 'books_stop', stop: yes }) });
      onNotice({ bad: false, text: yes ? `Stopped counting ${d.company}.` : `Counting ${d.company} again.` });
      onDocs();
    } catch (e) { onNotice({ bad: true, text: e.message }); }
    setAsking(false);
  }

  return (
    <div className={`card lead sent ${selected ? 'picked' : ''} ${expanded ? 'open' : ''}`}>
      <div className="row" {...rowProps(() => setExpanded(!expanded), expanded)}>
        <input type="checkbox" checked={selected} onClick={(e) => e.stopPropagation()} onChange={onToggle} title="Select" />
        <div className="row-main">
          <div className="row-title">{d.company || d.books_match_name || d.contact_name || showPhone(d.phone) || 'No company'}</div>
          <div className="row-sub"><span className={`sdot ${d.source}`} />{d.source}{d.created_by === 'crm-import' ? ' (from Zoho CRM)' : d.created_by === 'wa-history' ? ' (from old WhatsApp chats)' : ''} · → {d.salesman_name || 'salesman'}</div>
        </div>
        <div className="row-right">
          {d.books_stopped_on && <span className="status">Stopped</span>}
          {money && money.invoices > 0 && <span className="status ok" title="Zoho Books has invoiced this customer since the lead came in">Closed</span>}
          {d.books_match_status === 'confirmed' && money ? <span className="money">{aed(money.revenue)}</span>
            : d.books_match_status === 'suggested' ? <span className="status warn">Check match</span>
            : d.books_match_status === 'confirmed' ? <span className="status">Matched</span>
            : <span className="status">Not in Books yet</span>}
          <span className="row-time">{when(d.pushed_at)}</span>
          <span className="chev" aria-hidden="true">{expanded ? '−' : '+'}</span>
        </div>
      </div>

      {d.books_match_status === 'suggested' && d.books_match_name && (
        <div className="alert warn small match">
          <span>Same customer as <strong>{d.books_match_name}</strong> in Books? <span className="muted">({METHOD[d.books_match_method] || d.books_match_method})</span></span>
          <span className="match-btns">
            <button className="btn" disabled={asking} onClick={() => answer(true)}>Yes</button>
            <button className="btn ghost" disabled={asking} onClick={() => answer(false)}>No</button>
          </span>
        </div>
      )}

      {expanded && (
        <div className="row-body">
          {d.push_error && <div className="alert warn small">{d.push_error}</div>}
          {d.books_match_status === 'confirmed' && (
            <div className="earned">
              <span className="label">In Books{d.books_match_name ? ` · ${d.books_match_name}` : ''}</span>
              {money ? (
                <div className="earned-row">
                  <span className="earned-n">{aed(money.revenue)}</span>
                  <span className="muted small">
                    before VAT · {money.invoices} invoice{money.invoices === 1 ? '' : 's'}
                    {money.creditNotes ? `, ${money.creditNotes} credit note${money.creditNotes === 1 ? '' : 's'} taken off` : ''}
                    {money.quotes ? ` · ${money.quotes} quote${money.quotes === 1 ? '' : 's'} worth ${aed(money.quoted)}` : ''}
                  </span>
                </div>
              ) : <span className="muted small">Nothing pulled yet. It runs tonight, or press Sync now in Settings.</span>}
              {d.books_invoiced_under && <p className="muted small">Invoiced under {d.books_invoiced_under}. The lead still counts for {d.salesman_name || 'this salesman'}.</p>}
              <div className="stop-row">
                {d.books_stopped_on
                  ? <><span className="muted small">Counting stopped on {dubaiDay(d.books_stopped_on + 'T08:00:00Z')}.</span><button className="link small" disabled={asking} onClick={() => stop(false)}>Start counting again</button></>
                  : <><span className="muted small">Counting with no end date.</span><button className="link small danger-link" disabled={asking} onClick={() => stop(true)}>Stop counting</button></>}
              </div>
            </div>
          )}
          <Docs d={d} docs={docs} onDocs={onDocs} onNotice={onNotice} sent />
          <div className="row-end">
            {d.crm_lead_id && <a className="link small" href={CRM_LEAD_URL + d.crm_lead_id} target="_blank" rel="noreferrer">Open in CRM</a>}
            <button className="btn ghost" onClick={() => onRecall('filtered')}>Recall to Not a lead</button>
            <button className="btn" onClick={() => onRecall('draft')}>Recall to New leads</button>
          </div>
        </div>
      )}
    </div>
  );
}

function size(n) {
  if (!n) return '';
  return n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

// Files on a lead: copied from the email automatically, or dropped in by hand.
function Docs({ d, docs, onDocs, onNotice, sent = false }) {
  const [over, setOver] = useState(false);
  const [work, setWork] = useState('');
  const inputId = `files-${d.id}`;
  const isEmail = d.source === 'Email' && String(d.external_id || '').startsWith('email:');

  async function upload(files) {
    const list = [...files];
    if (!list.length) return;
    const notes = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      setWork(`Uploading ${i + 1} of ${list.length}: ${f.name}`);
      try {
        if (f.size > 20 * 1024 * 1024) throw new Error('bigger than 20 MB');
        const { path, token } = await api('/api/docs', { method: 'POST', body: JSON.stringify({ action: 'upload-url', draft_id: d.id, name: f.name, size: f.size }) });
        const up = await supabaseBrowser().storage.from('lead-docs').uploadToSignedUrl(path, token, f, { contentType: f.type || 'application/octet-stream' });
        if (up.error) throw new Error(up.error.message);
        const r = await api('/api/docs', { method: 'POST', body: JSON.stringify({ action: 'register', draft_id: d.id, path, name: f.name, type: f.type }) });
        if (r.note) notes.push(r.note);
      } catch (e) { notes.push(`${f.name} not added: ${e.message}`); }
    }
    setWork('');
    if (notes.length) onNotice({ bad: notes.some((n) => n.includes('not added') || n.includes('Not sent')), text: notes.join(' ') });
    onDocs();
  }

  async function fromEmail() {
    setWork('Getting files from the email…');
    try {
      const r = await api('/api/docs', { method: 'POST', body: JSON.stringify({ action: 'sync', draft_id: d.id }) });
      onNotice({ bad: (r.note || '').includes('Not sent'), text: r.note || 'Done.' });
    } catch (e) { onNotice({ bad: true, text: e.message }); }
    setWork('');
    onDocs();
  }

  async function remove(doc) {
    try { await api('/api/docs', { method: 'DELETE', body: JSON.stringify({ id: doc.id }) }); onDocs(); }
    catch (e) { onNotice({ bad: true, text: e.message }); }
  }

  return (
    <div className="docs">
      <div className="docs-head">
        <span className="label">Documents{docs.length ? ` (${docs.length})` : ''}</span>
        {isEmail && <button type="button" className="link" disabled={!!work} onClick={fromEmail}>Get files from email</button>}
      </div>
      {docs.length > 0 && (
        <ul className="doc-list">
          {docs.map((doc) => (
            <li key={doc.id}>
              <a href={doc.url || '#'} target="_blank" rel="noreferrer">{doc.name}</a>
              <span className="muted small">{size(doc.size)}</span>
              <span className={`tag ${doc.source === 'email' ? '' : 'ok'}`}>{doc.source === 'email' ? 'from email' : 'added'}</span>
              {doc.crm_attachment_id && <span className="tag ok">in CRM</span>}
              {!doc.crm_attachment_id && <button type="button" className="x small-x" title="Remove" onClick={() => remove(doc)}>×</button>}
            </li>
          ))}
        </ul>
      )}
      <label htmlFor={inputId}
        className={`drop ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}>
        {work || (sent ? 'Drop files here to add them to the CRM lead, or click to choose' : 'Drop files here (trade licence, VAT certificate, BOQ…) or click to choose')}
        <input id={inputId} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
      </label>
    </div>
  );
}

function Settings({ meta, salesmen, onClose }) {
  const [s, setS] = useState(null);
  const [rot, setRot] = useState([]);
  const [kw, setKw] = useState('');
  const [mayur, setMayur] = useState('');
  const [ignore, setIgnore] = useState('');
  const [emails, setEmails] = useState('');
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState(null);

  // Escape closes the drawer, like any pop-up.
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  useEffect(() => {
    api('/api/settings').then((j) => {
      setS(j);
      setRot(j.rotation.ids || []);
      setKw((j.keywords || []).join(', '));
      setMayur((j.mayur_numbers || []).join(', '));
      setIgnore((j.ignore_numbers || []).join(', '));
      setEmails((j.report_emails || []).join(', '));
    }).catch((e) => setMsg({ bad: true, text: e.message }));
  }, []);

  async function saveAll() {
    try {
      await api('/api/settings', { method: 'POST', body: JSON.stringify({
        rotation_ids: rot,
        keywords: kw.split(',').map((x) => x.trim()).filter(Boolean),
        mayur_numbers: mayur.split(',').map((x) => x.trim()).filter(Boolean),
        ignore_numbers: ignore.split(',').map((x) => x.trim()).filter(Boolean),
        report_emails: emails.split(',').map((x) => x.trim()).filter(Boolean),
      }) });
      setMsg({ bad: false, text: 'Saved.' });
    } catch (e) { setMsg({ bad: true, text: e.message }); }
  }

  async function sendTest() {
    setTesting(true); setMsg(null);
    try {
      const r = await api('/api/daily-email', { method: 'POST' });
      setMsg(r.sent ? { bad: false, text: `Sent to ${r.to.join(', ')}.` } : { bad: true, text: r.reason });
    } catch (e) { setMsg({ bad: true, text: e.message }); }
    setTesting(false);
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head"><h2>Settings</h2><button className="x" onClick={onClose} aria-label="Close settings">×</button></div>
        <button className="btn ghost signout-phone" onClick={async () => { await fetch('/api/logout', { method: 'POST' }).catch(() => {}); window.location.href = '/login'; }}>Sign out</button>

        <h3>Zoho connections</h3>
        <ConnectBox kind="crm" title="Zoho CRM" connected={meta.connected.crm}
          help="Use a Self Client created while logged in as a CRM admin (e.g. Adil)."
          scopes="ZohoCRM.modules.leads.ALL,ZohoCRM.modules.attachments.CREATE,ZohoCRM.users.READ,ZohoCRM.settings.fields.READ,ZohoCRM.settings.layouts.READ" />
        <ConnectBox kind="mail" title="Zoho Mail (Leads folder)" connected={meta.connected.mail}
          help="Use a Self Client created while logged in as tarun.s@lapizblue.com, because it reads that inbox. It can also send the one daily summary email from it."
          scopes="ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.messages.READ,ZohoMail.messages.CREATE" />
        <ConnectBox kind="books" title="Zoho Books (read only)" connected={meta.connected.books} reuse
          help="The same Self Client as Zoho CRM. Leave Client ID and Secret empty and the saved CRM ones are used; just generate a code with these scopes. The app only ever reads from Books."
          scopes="ZohoBooks.contacts.READ,ZohoBooks.invoices.READ,ZohoBooks.estimates.READ,ZohoBooks.creditnotes.READ,ZohoBooks.settings.READ" />

        {!s ? <p className="muted">Loading…</p> : (
          <>
            <h3>Round robin salesmen</h3>
            <p className="muted small">New leads with no salesman named are handed out in turn to the ticked people. You can always change it on the lead.</p>
            <div className="checks">
              {salesmen.map((u) => (
                <label key={u.id} className="check">
                  <input type="checkbox" checked={rot.includes(u.id)}
                    onChange={(e) => setRot(e.target.checked ? [...rot, u.id] : rot.filter((x) => x !== u.id))} />
                  {u.name} <span className="muted small">{u.role}</span>
                </label>
              ))}
              {!salesmen.length && <span className="muted">Connect Zoho CRM first to load salesmen.</span>}
            </div>

            <h3>WhatsApp keywords</h3>
            <p className="muted small">A message from a new WhatsApp number goes to Not a lead. As soon as any message from that number contains one of these words, it moves to New leads. All messages from one number in a week are kept together in one entry.</p>
            <textarea rows={4} value={kw} onChange={(e) => setKw(e.target.value)} />

            <h3>Mayur&apos;s WhatsApp numbers</h3>
            <p className="muted small">Messages from these numbers become a lead only when they contain /lead. Anything he sends in the next 10 minutes is added to that lead. His normal chat is never saved.</p>
            <input value={mayur} onChange={(e) => setMayur(e.target.value)} />

            <h3>Ignore these numbers</h3>
            <p className="muted small">Messages from these numbers are never saved (staff, suppliers, friends). Comma separated.
              People saved in the phone&apos;s WhatsApp contacts are ignored automatically: {s.contacts && s.contacts.count
                ? `${s.contacts.count} known contacts, last synced ${when(s.contacts.updated_at)}.`
                : 'no contacts synced yet.'}</p>
            <input value={ignore} onChange={(e) => setIgnore(e.target.value)} placeholder="9715..., 9715..." />
            <p className="muted small">Old chats (sent once by Meta after connecting, kept aside, never turned into leads by themselves): {
              !s.history || !s.history.chunks ? 'none received yet.'
                : s.history.error && !s.history.messages ? `not shared (${s.history.error}).`
                : `${s.history.messages} messages in ${s.history.threads} chats, saved in ${s.history.chunks} parts${s.history.phases_done && s.history.phases_done.length === 3 ? ', complete' : ', still arriving'}.`}</p>

            <h3>Daily email</h3>
            <p className="muted small">One email a day at 8:41am Dubai time: what needs a follow-up, yesterday&apos;s new leads and this month&apos;s money. It is skipped on days with nothing to say. Put the addresses below, separated by commas, and press Save settings before sending a test.</p>
            <input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="tarun.s@lapizblue.com" />
            <p className="muted small">{s.daily_email_last
              ? (s.daily_email_last.sent ? `Last sent ${when(s.daily_email_last.at)}.` : `Last run ${when(s.daily_email_last.at)}: ${s.daily_email_last.error || s.daily_email_last.reason}`)
              : 'Not sent yet.'} <a className="link small" href="/api/daily-email" target="_blank" rel="noreferrer">Preview today&apos;s email</a></p>
            <div className="row-end"><button className="btn" disabled={testing} onClick={sendTest}>{testing ? 'Sending…' : 'Send a test now'}</button></div>

            <h3>How money is counted</h3>
            <p className="muted small">Invoices minus credit notes, before VAT, from the day the lead came in, with no end date. To stop counting a customer, open the lead in Sent to CRM and press Stop counting.</p>

            <CrmImport />
            <WaImport />

            <BooksSync state={s.books_sync} />

            <div className="drawer-save">
              {msg && <div className={`alert ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
              <div className="row-end"><span className="muted small">Salesmen, keywords, numbers and emails save together.</span><button className="btn primary" onClick={saveAll}>Save settings</button></div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const counted = (c) =>
  `${c.contacts || 0} customers copied, ${c.matched || 0} leads matched, ${c.docs || 0} documents pulled, ${c.errors || 0} problems`;

// "Sync now" plus when the nightly copy last finished and what it did. The run stops itself
// after 50 seconds, so the button keeps calling until the pass is finished.
// Every Zoho CRM lead from 1 January 2026, brought in as Sent to CRM with the CRM owner as
// salesman. Fetch and the nightly run keep it topped up; this button redoes the whole year.
function CrmImport() {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { api('/api/crm-import').then((j) => setS(j.state)).catch(() => {}); }, []);
  async function run() {
    setBusy(true); setMsg(null);
    try {
      const r = await api('/api/crm-import', { method: 'POST', body: JSON.stringify({ full: true }) });
      setS(r);
      setMsg({ bad: false, text: `Checked ${r.seen} CRM lead${r.seen === 1 ? '' : 's'} since 1 Jan 2026: ${r.added} new, the rest were already here. Press Sync now below to match them to Books and pull their invoices.` });
    } catch (e) { setMsg({ bad: true, text: e.message }); }
    setBusy(false);
  }
  return (
    <>
      <h3>Leads from Zoho CRM</h3>
      <p className="muted small">
        Every CRM lead from 1 January 2026 is kept here under Sent to CRM, with its CRM owner as the
        salesman, so ROI covers the whole year and a lead already in CRM is never fetched as new.
        Fetch and the nightly run add new ones by themselves.
      </p>
      <p className="muted small">{s && s.at ? `Last checked ${when(s.at)}: ${s.total || 0} brought in so far.` : 'Not brought in yet.'}</p>
      {msg && <div className={`alert ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
      <div className="row-end">
        <button className="btn" disabled={busy} onClick={run}>{busy ? 'Bringing in…' : 'Bring in all CRM leads since 1 Jan 2026'}</button>
      </div>
    </>
  );
}

function WaImport() {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { api('/api/wa-import').then((j) => setS(j.state)).catch(() => {}); }, []);
  async function run() {
    setBusy(true); setMsg(null);
    try {
      const r = await api('/api/wa-import', { method: 'POST', body: JSON.stringify({ save: true }) });
      setS(r);
      // AI reads a few at a time; Groq only allows so many calls a minute.
      let left = r.added, done = 0;
      for (let i = 0; i < 60 && left > 0; i++) {
        setMsg({ bad: false, text: `${r.added} new leads from old chats. AI is reading them: ${done} done, ${left} left…` });
        const e = await api('/api/wa-import', { method: 'POST', body: JSON.stringify({ enrich: 6 }) });
        done += e.parsed; left = e.left;
        if (e.slowDown) await new Promise((ok) => setTimeout(ok, 20000));
      }
      setMsg({ bad: false, text: `${r.added} new leads from old chats (${r.alreadyInApp} were already here). ${left ? `${left} still to be read by AI; press again later.` : 'AI has read them all.'} Press Sync now below to find their invoices.` });
    } catch (e) { setMsg({ bad: true, text: e.message }); }
    setBusy(false);
  }
  return (
    <>
      <h3>Leads from old WhatsApp chats</h3>
      <p className="muted small">
        Reads the old chats WhatsApp shared when it was connected (Meta shares about 6 months, so
        from June 2026). A customer handed to a salesman, or one asking about a product, becomes a
        lead under Sent to CRM with that salesman. Nothing is sent to Zoho.
      </p>
      <p className="muted small">{s && s.at ? `Last run ${when(s.at)}: ${s.added || 0} added, ${s.alreadyInApp || 0} already here.` : 'Not run yet.'}</p>
      {msg && <div className={`alert ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
      <div className="row-end">
        <button className="btn" disabled={busy} onClick={run}>{busy ? 'Working…' : 'Make leads from old WhatsApp chats'}</button>
      </div>
    </>
  );
}

function BooksSync({ state }) {
  const [s, setS] = useState(state || null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function syncNow() {
    setBusy(true); setMsg(null);
    try {
      let r = null;
      // Each call does one slice of work; ten rounds is plenty for a normal night.
      for (let i = 0; i < 10; i++) {
        r = await api('/api/books-sync', { method: 'POST', body: JSON.stringify({ restart: i === 0 }) });
        setS(r);
        if (r.done) break;
      }
      const c = (r && r.counts) || {};
      setMsg({
        bad: (c.errors || 0) > 0,
        text: `${r && r.done ? 'Finished' : 'Still going, it will carry on tonight'}: ${counted(c)}.${(r && r.errors && r.errors.length) ? ' ' + r.errors.join(' | ') : ''}`,
      });
    } catch (e) { setMsg({ bad: true, text: e.message }); }
    setBusy(false);
  }

  const done = s && s.last;
  return (
    <>
      <h3>Zoho Books sync</h3>
      <p className="muted small">
        Runs by itself every night at 2am Dubai time: copies the customers from both organisations,
        matches them to leads already sent to CRM, and pulls their quotes, invoices and credit notes.
      </p>
      <p className="muted small">
        {done
          ? `Last finished ${when(done.at)} — ${counted(done.counts || {})}.`
          : s && s.stage && s.stage !== 'done'
            ? `Running for the first time (${s.stage}). It carries on each night until it is done.`
            : 'It has not run yet.'}
        {s && s.stage && s.stage !== 'done' && done ? ` A new pass is part-way through (${s.stage}).` : ''}
      </p>
      {msg && <div className={`alert ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
      <div className="row-end">
        <button className="btn" disabled={busy} onClick={syncNow}>{busy ? 'Syncing…' : 'Sync now'}</button>
      </div>
    </>
  );
}

function ConnectBox({ kind, title, connected, help, scopes, reuse = false }) {
  const [open, setOpen] = useState(!connected);
  const [f, setF] = useState({ client_id: '', client_secret: '', code: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  async function go(e) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await api('/api/connect', { method: 'POST', body: JSON.stringify({ kind, ...f }) });
      setMsg({ bad: false, text: 'Connected.' });
      setF({ client_id: '', client_secret: '', code: '' });
    } catch (err) { setMsg({ bad: true, text: err.message }); }
    setBusy(false);
  }

  return (
    <div className="connect">
      <div className="connect-head">
        <strong>{title}</strong>
        <span className={`tag ${connected ? 'ok' : ''}`}>{connected ? 'Connected' : 'Not connected'}</span>
        <button className="link" onClick={() => setOpen(!open)}>{open ? 'Hide' : connected ? 'Reconnect' : 'Connect'}</button>
      </div>
      {open && (
        <form onSubmit={go}>
          <p className="muted small">{help} In the API Console, Self Client &gt; Generate Code, paste these scopes, pick 10 minutes, then paste the code below right away.</p>
          <code className="scopes">{scopes}</code>
          {connected && <p className="muted small">Already connected: leave Client ID and Secret empty to keep the saved ones, and only paste the new code.</p>}
          <label>Client ID<input value={f.client_id} onChange={(e) => setF({ ...f, client_id: e.target.value })} required={!connected && !reuse} /></label>
          <label>Client Secret<input type="password" value={f.client_secret} onChange={(e) => setF({ ...f, client_secret: e.target.value })} required={!connected && !reuse} /></label>
          <label>Generated code<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></label>
          {msg && <div className={`alert ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
          <button className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
        </form>
      )}
    </div>
  );
}

const pct = (n, max) => (n ? Math.max(2, Math.round((n / max) * 100)) : 0);

// The Reports tab. It only counts leads already sent to CRM, by the day the lead came in.
// All the counting happens in /api/reports; this picks the period and shows the numbers.
// Follow-ups: every lead that needs someone to act, grouped by why, oldest first. The same
// lists go into the one daily email.
const FOLLOW_HELP = {
  waiting: 'Open New leads, fill the missing fields and push them, or mark them Not a lead.',
  check: 'Open Sent to CRM and answer Yes or No on the yellow box.',
  no_quote: 'The salesman has not sent a quote yet. Ask them to call the customer.',
  quote_open: 'A quote was sent but nothing invoiced since. Ask the salesman to chase it.',
  not_found: 'Not set up as a customer in Books yet. Either still talking, or the lead went cold.',
};

function Followups({ onCount }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    api('/api/followups').then((j) => {
      setData(j);
      onCount(Object.keys(j.labels || {}).reduce((t, k) => t + (j[k] || []).length, 0));
    }).catch((e) => setErr(e.message));
  }, [onCount]);
  if (err) return <div className="alert bad">{err}</div>;
  if (!data) return <div className="loading">Loading…</div>;
  const keys = Object.keys(data.labels).filter((k) => (data[k] || []).length);
  if (!keys.length) return <div className="empty">Nothing needs a follow-up right now.</div>;
  return (
    <section className="list">
      {keys.map((k) => (
        <div className="card" key={k}>
          <h3 className="rt-title">{data.labels[k]} <span className="side-count alarm inline">{data[k].length}</span></h3>
          <p className="muted small">{FOLLOW_HELP[k]}</p>
          <div className="rt-wrap">
            <table className="rt">
              <thead><tr><th>Company</th><th>Salesman</th><th className="num">Waiting</th>{k === 'quote_open' && <th className="num">Quote</th>}</tr></thead>
              <tbody>
                {data[k].map((x) => (
                  <tr key={x.id}>
                    <td>{x.company}{x.match ? <span className="muted small"> · Books: {x.match}</span> : null}</td>
                    <td className="nowrap">{x.salesman || <span className="muted">none</span>}</td>
                    <td className="num nowrap">{x.days} day{x.days === 1 ? '' : 's'}</td>
                    {k === 'quote_open' && <td className="num nowrap">{x.quote} · {aed(x.amount)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}

// The ROI page: what each salesman's leads turned into in Zoho Books. All counting is done on
// the server; this only draws it.
function Roi() {
  const [period, setPeriod] = useState('month');
  const [month, setMonth] = useState(dubaiToday().slice(0, 7));
  const [year, setYear] = useState(dubaiToday().slice(0, 4));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [f, setF] = useState({ salesman: '', source: '', own: false });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);

  const query = useMemo(() => {
    const p = new URLSearchParams({ period });
    if (period === 'pick_month') p.set('month', month);
    if (period === 'pick_year') p.set('year', year);
    if (period === 'custom') { if (from) p.set('from', from); if (to) p.set('to', to); }
    for (const k of ['salesman', 'source']) if (f[k]) p.set(k, f[k]);
    if (f.own) p.set('own', '1');
    return p.toString();
  }, [period, month, year, from, to, f]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setErr(null);
    api(`/api/roi?${query}`)
      .then((j) => { if (alive) { setData(j); setLoading(false); } })
      .catch((e) => { if (alive) { setErr(e.message); setLoading(false); } });
    return () => { alive = false; };
  }, [query]);

  const years = useMemo(() => {
    const y = Number(dubaiToday().slice(0, 4));
    return Array.from({ length: 6 }, (_, i) => String(y - i));
  }, []);

  const r = data || {};
  const t = r.totals || {};
  const people = r.bySalesman || [];
  const topMoney = Math.max(1, ...people.map((p) => Math.max(0, p.revenue)));
  const months = r.byMonth || [];
  const topMonth = Math.max(1, ...months.map((m) => Math.max(0, m.revenue)));
  const brands = (r.byBrand || []).filter((b) => b.revenue);
  const topBrand = Math.max(1, ...brands.map((b) => Math.max(0, b.revenue)));
  const sources = (r.bySource || []).filter((b) => b.revenue);
  const short = (n) => Number(n || 0).toLocaleString('en-AE', { maximumFractionDigits: 0 });

  return (
    <section className="report roi">
      <div className="card">
        <div className="chips">
          {PERIODS.map((p) => (
            <button type="button" key={p.key} className={`chip ${period === p.key ? 'on' : ''}`} onClick={() => setPeriod(p.key)}>{p.label}</button>
          ))}
        </div>
        <div className="rrow">
          {period === 'pick_month' && <label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>}
          {period === 'pick_year' && (
            <label>Year<select value={year} onChange={(e) => setYear(e.target.value)}>{years.map((y) => <option key={y}>{y}</option>)}</select></label>
          )}
          {period === 'custom' && <>
            <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </>}
          <label>Salesman
            <select value={f.salesman} onChange={(e) => setF({ ...f, salesman: e.target.value })}>
              <option value="">All salesmen</option>
              {(r.salesmen || []).map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
          <label>Source
            <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
              <option value="">All sources</option>
              {(r.sources || []).map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
        </div>
        {r.ownCount > 0 && !f.source && (
          <label className="check-line">
            <input type="checkbox" checked={!!f.own} onChange={(e) => setF({ ...f, own: e.target.checked })} />
            Include leads salesmen found themselves ({r.ownCount}: Self Research and Cold Call in Zoho CRM)
          </label>
        )}
      </div>

      {err && <div className="alert bad">{err}</div>}
      {loading && !data && <div className="loading">Loading…</div>}

      {data && (
        <>
          <div className={`tiles ${loading ? 'dim' : ''}`}>
            <div className="tile main">
              <span className="tile-k">Money earned</span>
              <span className="tile-v">{aed(t.revenue)}</span>
              <span className="tile-s">before VAT · {t.invoices || 0} invoice{t.invoices === 1 ? '' : 's'} · {r.range && r.range.label}</span>
            </div>
            <div className="tile">
              <span className="tile-k">Leads in</span>
              <span className="tile-v">{t.leads || 0}</span>
              <span className="tile-s">{t.matched || 0} found in Books</span>
            </div>
            <div className="tile">
              <span className="tile-k">Closed</span>
              <span className="tile-v">{t.conversion || 0}%</span>
              <span className="tile-s">{t.buyers || 0} of {t.leads || 0} leads have an invoice</span>
            </div>
            <div className="tile">
              <span className="tile-k">Lifetime value</span>
              <span className="tile-v">{aed(t.lifetime)}</span>
              <span className="tile-s">all invoices of these {t.buyers || 0} customers, lead day to today{t.daysToClose != null ? ` · closed in ${t.daysToClose} days (middle)` : ''}</span>
            </div>
          </div>

          {r.spend && (
            <div className="tiles three">
              <div className="tile">
                <span className="tile-k">Ad spend</span>
                <span className="tile-v">{aed(r.spend.amount)}</span>
                <span className="tile-s">typed in below, for this period</span>
              </div>
              <div className="tile">
                <span className="tile-k">Return</span>
                <span className="tile-v">{r.spend.times == null ? '–' : `${r.spend.times}x`}</span>
                <span className="tile-s">money earned for every AED 1 spent</span>
              </div>
              <div className="tile">
                <span className="tile-k">ROI</span>
                <span className={`tile-v ${r.spend.percent < 0 ? 'neg' : ''}`}>{r.spend.percent == null ? '–' : `${r.spend.percent}%`}</span>
                <span className="tile-s">(money earned minus spend) divided by spend</span>
              </div>
            </div>
          )}
          {!r.spend && <p className="muted small">Ad spend and ROI % are for the whole company, so they hide when one salesman or source is picked.</p>}

          {t.waiting > 0 && (
            <div className="alert warn">{t.waiting} lead{t.waiting === 1 ? ' is' : 's are'} waiting for a Yes or No in Sent to CRM. Their money is not counted until someone answers.</div>
          )}

          <div className="card">
            <h3 className="rt-title">Salesman scorecard</h3>
            <p className="muted small">Leads and Closed count leads that came in this period. Money counts invoices dated in this period. Lifetime is every invoice of their closed customers from the lead day to today. Quotes are never counted as money.</p>
            {people.length === 0 ? <p className="muted">Nothing in this period.</p> : (
              <div className="rt-wrap">
                <table className="rt">
                  <thead><tr><th>Salesman</th><th className="num">Leads</th><th className="num">Closed</th><th className="num">Money</th><th className="num">Lifetime</th><th className="num">Per closed</th><th className="num">Days to close</th></tr></thead>
                  <tbody>
                    {people.map((p) => (
                      <tr key={p.name} className="click" onClick={() => setF({ ...f, salesman: f.salesman === p.name ? '' : p.name })}>
                        <td>{p.name}<div className="bar" style={{ width: `${pct(Math.max(0, p.revenue), topMoney)}%` }} /></td>
                        <td className="num">{p.leads}</td>
                        <td className="num">{p.buyers} <span className="muted small">({p.conversion}%)</span></td>
                        <td className="num strong">{short(p.revenue)}</td>
                        <td className="num">{short(p.lifetime)}</td>
                        <td className="num">{short(p.avgLifetime)}</td>
                        <td className="num muted">{p.daysToClose == null ? '–' : p.daysToClose}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="cards2">
            <div className="card">
              <h3 className="rt-title">Money by month</h3>
              {months.length === 0 ? <p className="muted">Nothing in this period.</p> : (
                <div className="mbars">
                  {months.map((m) => (
                    <div key={m.key} className="mbar" title={`${monthName(m.key)}: ${aed(m.revenue)}`}>
                      <span className="mbar-v">{short(m.revenue)}</span>
                      <div className="mbar-fill" style={{ height: `${Math.max(3, pct(Math.max(0, m.revenue), topMonth))}%` }} />
                      <span className="mbar-k">{monthName(m.key)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="card">
              <h3 className="rt-title">By brand</h3>
              <p className="muted small">A lead with several brands shares its money equally between them.</p>
              {brands.length === 0 ? <p className="muted">Nothing in this period.</p> : (
                <ul className="hbars">
                  {brands.map((b) => (
                    <li key={b.name}><span>{b.name}</span><b>{short(b.revenue)}</b><div className="bar" style={{ width: `${pct(Math.max(0, b.revenue), topBrand)}%` }} /></li>
                  ))}
                </ul>
              )}
              {sources.length > 0 && <>
                <h3 className="rt-title sub">By source</h3>
                <ul className="hbars">
                  {sources.map((b) => <li key={b.name}><span><span className={`sdot ${b.name}`} /> {b.name}</span><b>{short(b.revenue)}</b></li>)}
                </ul>
              </>}
            </div>
          </div>

          <AdSpend onChange={() => setF({ ...f })} />

          <div className="card">
            <h3 className="rt-title">Customer lifetime value</h3>
            <p className="muted small">Every lead from this period that turned into a customer, and everything Books has invoiced them from the lead day until today. Bought in several months means the salesman kept the customer coming back.</p>
            {(r.lifetime || []).length === 0 ? <p className="muted">No lead from this period has an invoice yet.</p> : (
              <div className="rt-wrap">
                <table className="rt">
                  <thead><tr><th>Company</th><th>Salesman</th><th>Lead</th><th>First invoice</th><th className="num">Days</th><th className="num">Invoices</th><th className="num">Months</th><th>Last invoice</th><th className="num">Lifetime</th></tr></thead>
                  <tbody>
                    {r.lifetime.map((l) => (
                      <tr key={l.id}>
                        <td>{l.company}{l.stopped && <span className="status small-status">Stopped</span>}</td>
                        <td className="nowrap">{l.salesman}</td>
                        <td className="nowrap">{dubaiDay(l.leadDay + 'T08:00:00Z')}</td>
                        <td className="nowrap">{dubaiDay(l.firstInvoice + 'T08:00:00Z')}</td>
                        <td className="num">{l.daysToClose}</td>
                        <td className="num">{l.invoices}</td>
                        <td className="num">{l.months}</td>
                        <td className="nowrap">{dubaiDay(l.lastInvoice + 'T08:00:00Z')}</td>
                        <td className="num strong">{short(l.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h3 className="rt-title">Top leads</h3>
            {(r.topLeads || []).length === 0 ? <p className="muted">No lead earned money in this period yet.</p> : (
              <div className="rt-wrap">
                <table className="rt">
                  <thead><tr><th>Company</th><th>Salesman</th><th>Came in</th><th className="num">Invoices</th><th className="num">Money</th></tr></thead>
                  <tbody>
                    {r.topLeads.map((l) => (
                      <tr key={l.id}>
                        <td>{l.company}{l.stopped && <span className="status small-status">Stopped</span>}</td>
                        <td className="nowrap">{l.salesman}</td>
                        <td className="nowrap">{dubaiDay(l.leadDay + 'T08:00:00Z')}</td>
                        <td className="num">{l.invoices}</td>
                        <td className="num strong">{short(l.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// Ad spend per month and channel, typed in by hand. Saving the same month and channel again
// replaces the amount, so a mistake is fixed by typing it again.
function AdSpend({ onChange }) {
  const [rows, setRows] = useState([]);
  const [channels, setChannels] = useState([]);
  const [form, setForm] = useState({ month: dubaiToday().slice(0, 7), channel: '', amount: '' });
  const [msg, setMsg] = useState(null);
  const load = useCallback(() => api('/api/spend').then((j) => { setRows(j.rows || []); setChannels(j.channels || []); }).catch((e) => setMsg({ bad: true, text: e.message })), []);
  useEffect(() => { load(); }, [load]);

  async function add() {
    setMsg(null);
    try {
      await api('/api/spend', { method: 'POST', body: JSON.stringify(form) });
      setForm({ ...form, amount: '' });
      await load(); onChange();
    } catch (e) { setMsg({ bad: true, text: e.message }); }
  }
  async function remove(id) {
    if (!confirm('Remove this ad spend line?')) return;
    try { await api(`/api/spend?id=${id}`, { method: 'DELETE' }); await load(); onChange(); } catch (e) { setMsg({ bad: true, text: e.message }); }
  }

  return (
    <div className="card">
      <h3 className="rt-title">Ad spend</h3>
      <p className="muted small">What was spent on ads each month, in AED. Typing the same month and channel again replaces it.</p>
      <div className="rrow">
        <label>Month<input type="month" value={form.month} onChange={(e) => setForm({ ...form, month: e.target.value })} /></label>
        <label>Where
          <select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
            <option value="">Pick one</option>
            {channels.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label>Amount (AED)<input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="5000" /></label>
        <button className="btn primary" disabled={!form.month || !form.channel || form.amount === ''} onClick={add}>Save</button>
      </div>
      {msg && <div className={`alert ${msg.bad ? 'bad' : 'good'} small`}>{msg.text}</div>}
      {rows.length > 0 && (
        <div className="rt-wrap">
          <table className="rt">
            <thead><tr><th>Month</th><th>Where</th><th className="num">AED</th><th /></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td className="nowrap">{monthName(x.month)}</td>
                  <td>{x.channel}</td>
                  <td className="num">{Number(x.amount).toLocaleString('en-AE')}</td>
                  <td className="num"><button className="link small danger-link" onClick={() => remove(x.id)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const monthName = (key) => {
  const [y, m] = String(key).split('-');
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1] || '?'} ${String(y).slice(2)}`;
};

function Reports({ meta, onNotice }) {
  const [period, setPeriod] = useState('month');
  const [month, setMonth] = useState(dubaiToday().slice(0, 7));
  const [year, setYear] = useState(dubaiToday().slice(0, 4));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [f, setF] = useState({ salesman: '', brand: '', source: '' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [csvBusy, setCsvBusy] = useState(false);

  const query = useMemo(() => {
    const p = new URLSearchParams({ period });
    if (period === 'pick_month') p.set('month', month);
    if (period === 'pick_year') p.set('year', year);
    if (period === 'custom') { if (from) p.set('from', from); if (to) p.set('to', to); }
    for (const k of ['salesman', 'brand', 'source']) if (f[k]) p.set(k, f[k]);
    return p.toString();
  }, [period, month, year, from, to, f]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setErr(null);
    api(`/api/reports?${query}`)
      .then((j) => { if (alive) { setData(j); setLoading(false); } })
      .catch((e) => { if (alive) { setErr(e.message); setData(null); setLoading(false); } });
    return () => { alive = false; }; // a slow answer must not overwrite a newer one
  }, [query]);

  // The dropdowns list the CRM values plus whatever turns up in the report, so a salesman who
  // has left, or a brand hidden in the app, can still be picked.
  const options = useMemo(() => {
    const union = (a, b) => [...new Set([...(a || []), ...(b || [])])]
      .filter((x) => x && !x.startsWith('No '))
      .sort((x, y) => x.localeCompare(y));
    return {
      salesmen: union(meta.users.map((u) => u.name), ((data && data.bySalesman) || []).map((r) => r.name)),
      brands: union(meta.products, ((data && data.byBrand) || []).map((r) => r.name)),
    };
  }, [meta, data]);

  const years = useMemo(() => {
    const thisYear = Number(dubaiToday().slice(0, 4));
    return Array.from({ length: 6 }, (_, i) => String(thisYear - i));
  }, []);

  async function exportCsv() {
    setCsvBusy(true);
    try {
      const res = await fetch(`/api/reports?${query}&format=csv`);
      if (res.status === 401) { window.location.href = '/login'; return; }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Export failed (${res.status})`);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `lapiz-leads-${dubaiToday()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) { onNotice({ bad: true, text: e.message }); }
    setCsvBusy(false);
  }

  const r = data || {};
  const chosen = [f.salesman, f.brand, f.source].filter(Boolean);
  const pickFilter = (k, name) => setF((cur) => ({ ...cur, [k]: cur[k] === name ? '' : name }));
  const maxMonth = Math.max(1, ...(r.byMonth || []).map((m) => m.count));

  return (
    <section className="report">
      <div className="card">
        <div className="chips">
          {PERIODS.map((p) => (
            <button type="button" key={p.key} className={`chip ${period === p.key ? 'on' : ''}`} onClick={() => setPeriod(p.key)}>{p.label}</button>
          ))}
        </div>

        {period === 'pick_month' && (
          <div className="rrow">
            <label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
          </div>
        )}
        {period === 'pick_year' && (
          <div className="rrow">
            <label>Year
              <select value={year} onChange={(e) => setYear(e.target.value)}>
                {years.map((y) => <option key={y}>{y}</option>)}
              </select>
            </label>
          </div>
        )}
        {period === 'custom' && (
          <div className="rrow">
            <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
        )}

        <div className="rrow">
          <label>Salesman
            <select value={f.salesman} onChange={(e) => setF({ ...f, salesman: e.target.value })}>
              <option value="">All salesmen</option>
              {options.salesmen.map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
          <label>Brand
            <select value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })}>
              <option value="">All brands</option>
              {options.brands.map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
          <label>Source
            <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
              <option value="">All sources</option>
              {SOURCES.map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
          {chosen.length > 0 && <button className="link" onClick={() => setF({ salesman: '', brand: '', source: '' })}>Clear filters</button>}
        </div>
      </div>

      {err && <div className="alert bad">{err}</div>}

      <div className="card stat">
        <span className="n">{loading ? '…' : r.total || 0}</span>
        <span className="stat-text">
          <strong>lead{r.total === 1 ? '' : 's'} sent to CRM</strong>
          <span className="muted small">{(r.range && r.range.label) || ''}{chosen.length ? ` · ${chosen.join(' · ')}` : ''}</span>
        </span>
        <button className="btn" disabled={csvBusy || loading || !r.total} onClick={exportCsv}>{csvBusy ? 'Preparing…' : 'Export CSV'}</button>
      </div>

      <div className="cards2">
        <CountTable title="By salesman" head="Salesman" note="Click a row to show only that salesman."
          rows={r.bySalesman} loading={loading} active={f.salesman} onPick={(n) => pickFilter('salesman', n)} />
        <CountTable title="By brand" head="Brand" note="One lead can have several brands, so these add up to more than the total. Click a row to show only that brand."
          rows={r.byBrand} loading={loading} active={f.brand} onPick={(n) => pickFilter('brand', n)} />
      </div>

      <div className="card">
        <h3 className="rt-title">By month</h3>
        {loading ? <p className="muted">Counting…</p> : !(r.byMonth || []).length ? <p className="muted">Nothing in this period.</p> : (
          <div className="rt-wrap">
            <table className="rt">
              <thead><tr><th>Month</th><th className="num">Leads</th><th className="bar-col"> </th></tr></thead>
              <tbody>
                {r.byMonth.map((m) => (
                  <tr key={m.key}>
                    <td className="nowrap">{m.label}</td>
                    <td className="num">{m.count}</td>
                    <td className="bar-col"><div className="bar" style={{ width: `${pct(m.count, maxMonth)}%` }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h3 className="rt-title">The leads</h3>
        {loading ? <p className="muted">Loading…</p> : !(r.leads || []).length ? <p className="muted">No leads in this period.</p> : (
          <>
            <div className="rt-wrap">
              <table className="rt">
                <thead>
                  <tr><th>Date in</th><th>Date sent</th><th>Company</th><th>Salesman</th><th>Brands</th><th>Source</th></tr>
                </thead>
                <tbody>
                  {r.leads.map((d) => (
                    <tr key={d.id}>
                      <td className="nowrap">{dubaiDay(d.created_at)}</td>
                      <td className="nowrap">{dubaiDay(d.pushed_at)}</td>
                      <td>{d.crm_lead_id
                        ? <a className="link" href={CRM_LEAD_URL + d.crm_lead_id} target="_blank" rel="noreferrer">{d.company}</a>
                        : d.company}</td>
                      <td>{d.salesman_name || '—'}</td>
                      <td>{(d.products || []).join(', ') || '—'}</td>
                      <td><span className={`pill ${d.source}`}>{d.source}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {r.total > r.shown && <p className="muted small">Showing the newest {r.shown} of {r.total}. Export CSV for the whole list.</p>}
          </>
        )}
      </div>
    </section>
  );
}

// One of the two count tables. Clicking a row filters the whole report by that value.
function CountTable({ title, head, note, rows, loading, active, onPick }) {
  const list = rows || [];
  return (
    <div className="card">
      <h3 className="rt-title">{title}</h3>
      {note && <p className="muted small">{note}</p>}
      {loading ? <p className="muted">Counting…</p> : !list.length ? <p className="muted">Nothing in this period.</p> : (
        <div className="rt-wrap">
          <table className="rt">
            <thead><tr><th>{head}</th><th className="num">Leads</th><th className="num">Share</th></tr></thead>
            <tbody>
              {list.map((row) => {
                const pickable = !row.name.startsWith('No '); // "No salesman" cannot be a filter
                const on = active === row.name;
                return (
                  <tr key={row.name} className={`${pickable ? 'click' : ''} ${on ? 'on' : ''}`}
                    onClick={pickable ? () => onPick(row.name) : undefined}
                    title={pickable ? (on ? 'Click to remove this filter' : `Show only ${row.name}`) : ''}>
                    <td>{row.name}</td>
                    <td className="num">{row.count}</td>
                    <td className="num">{row.share}%<div className="bar" style={{ width: `${pct(row.share, 100)}%` }} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
