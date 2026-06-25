import { useEffect, useState, useCallback, useMemo } from 'react';
import { RefreshCw, Search, Plus, LayoutList, LayoutGrid, Trash2, X, ChevronDown, ChevronUp } from 'lucide-react';
import * as XLSX from 'xlsx';
import { leads as leadsApi, inbox } from '../lib/api';
import type { Lead, EmailEvent } from '../lib/types';
import { StatusBadge, TempBadge, Badge, EventTypeBadge } from '../components/Badge';
import { LoadingState, ErrorState, EmptyState, Spinner } from '../components/States';
import Modal, { Field, Input, SubmitButton, Textarea } from '../components/Modal';

const STATUSES = [
  'New', 'In Sequence', 'Replied', 'Interested', 'Clarifying',
  'Soft Opportunity', 'Meeting Scheduling', 'Meeting Scheduled',
  'RFP Requested', 'Not Interested', 'Bounce', 'Do Not Contact',
];
const TEMPERATURES = ['hot', 'warm', 'cold'];

// ─── Lead Detail Modal ────────────────────────────────────────────────────────

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function LeadDetailModal({
  lead,
  onClose,
  onDeleted,
  onUpdated,
}: {
  lead: Lead;
  onClose: () => void;
  onDeleted: () => void;
  onUpdated: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Status change
  const [newStatus, setNewStatus] = useState(lead.status);
  const [statusSaving, setStatusSaving] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSaved, setStatusSaved] = useState(false);

  // Temperature change
  const [newTemp, setNewTemp] = useState(lead.lead_temperature);
  const [tempSaving, setTempSaving] = useState(false);
  const [tempError, setTempError] = useState<string | null>(null);
  const [tempSaved, setTempSaved] = useState(false);

  // Conversation history
  const [events, setEvents] = useState<EmailEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    inbox.events({ lead_id: lead.id, limit: '50' })
      .then((evs) => setEvents(evs.slice().reverse()))
      .catch(() => {})
      .finally(() => setEventsLoading(false));
  }, [lead.id]);

  async function handleStatusSave() {
    if (newStatus === lead.status) return;
    setStatusSaving(true);
    setStatusError(null);
    setStatusSaved(false);
    try {
      await leadsApi.update(lead.id, { status: newStatus });
      setStatusSaved(true);
      onUpdated();
      setTimeout(() => setStatusSaved(false), 2000);
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'שגיאה בשמירה');
    } finally {
      setStatusSaving(false);
    }
  }

  async function handleTempSave() {
    if (newTemp === lead.lead_temperature) return;
    setTempSaving(true);
    setTempError(null);
    setTempSaved(false);
    try {
      await leadsApi.update(lead.id, { lead_temperature: newTemp as 'cold' | 'warm' | 'hot' });
      setTempSaved(true);
      onUpdated();
      setTimeout(() => setTempSaved(false), 2000);
    } catch (e) {
      setTempError(e instanceof Error ? e.message : 'שגיאה בשמירה');
    } finally {
      setTempSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await leadsApi.delete(lead.id);
      onDeleted();
      onClose();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : 'מחיקה נכשלה');
      setDeleting(false);
    }
  }

  return (
    <Modal title="פרטי ליד" onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-xs text-gray-500 mb-0.5">שם</p>
            <p className="text-sm text-gray-200 font-medium">{lead.first_name} {lead.last_name || ''}</p>
          </div>
          <div>
            <p className="text-xs text-gray-500 mb-0.5">אימייל</p>
            <p className="text-sm text-gray-300 font-mono break-all">{lead.email}</p>
          </div>
          <div>
            <p className="text-xs text-gray-500 mb-0.5">חברה</p>
            <p className="text-sm text-gray-200">{lead.company}</p>
          </div>
          <div>
            <p className="text-xs text-gray-500 mb-0.5">תפקיד</p>
            <p className="text-sm text-gray-200">{lead.role || '—'}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 items-center pt-1">
          <TempBadge temp={lead.lead_temperature} />
          <span className={`text-sm font-semibold ml-auto ${
            lead.lead_score >= 71 ? 'text-red-400' :
            lead.lead_score >= 31 ? 'text-amber-400' : 'text-blue-400'
          }`}>
            Score: {lead.lead_score}
          </span>
        </div>

        {/* Manual status change */}
        <div className="bg-gray-800/40 border border-gray-700 rounded-lg px-3 py-3 space-y-2">
          <p className="text-xs font-medium text-gray-400">שינוי סטטוס</p>
          <div className="flex items-center gap-2">
            <select
              value={newStatus}
              onChange={(e) => { setNewStatus(e.target.value); setStatusSaved(false); }}
              className="flex-1 px-2 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-sm text-gray-200 focus:outline-none focus:border-indigo-500"
            >
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <button
              onClick={handleStatusSave}
              disabled={statusSaving || newStatus === lead.status}
              className="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 transition-colors"
            >
              {statusSaving ? <Spinner className="w-3 h-3" /> : statusSaved ? '✓' : 'שמור'}
            </button>
          </div>
          {statusError && <p className="text-xs text-red-400">{statusError}</p>}
          {statusSaved && <p className="text-xs text-emerald-400">סטטוס עודכן בהצלחה</p>}
        </div>

        {/* Manual temperature change */}
        <div className="bg-gray-800/40 border border-gray-700 rounded-lg px-3 py-3 space-y-2">
          <p className="text-xs font-medium text-gray-400">שינוי טמפרטורה</p>
          <div className="flex items-center gap-2">
            <select
              value={newTemp}
              onChange={(e) => { setNewTemp(e.target.value); setTempSaved(false); }}
              className="flex-1 px-2 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-sm text-gray-200 focus:outline-none focus:border-indigo-500"
            >
              {TEMPERATURES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <button
              onClick={handleTempSave}
              disabled={tempSaving || newTemp === lead.lead_temperature}
              className="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 transition-colors"
            >
              {tempSaving ? <Spinner className="w-3 h-3" /> : tempSaved ? '✓' : 'שמור'}
            </button>
          </div>
          {tempError && <p className="text-xs text-red-400">{tempError}</p>}
          {tempSaved && <p className="text-xs text-emerald-400">טמפרטורה עודכנה בהצלחה</p>}
        </div>

        {lead.email_suppressed && (
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
            <p className="text-xs text-red-400">
              מדוכא — {lead.email_suppressed_reason || 'ללא סיבה'}
            </p>
          </div>
        )}

        <div className="flex gap-4 text-xs text-gray-600 pt-1">
          <span>נוצר: {new Date(lead.created_at).toLocaleDateString()}</span>
          <span>עודכן: {new Date(lead.updated_at).toLocaleDateString()}</span>
        </div>

        {/* Conversation history */}
        <div className="border-t border-gray-800 pt-3">
          <button
            onClick={() => setHistoryOpen((v) => !v)}
            className="flex items-center gap-2 text-sm text-gray-400 hover:text-gray-200 transition-colors w-full"
          >
            {historyOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span className="font-medium">היסטוריית תקשורת</span>
            {!eventsLoading && <span className="text-gray-600 text-xs">({events.length})</span>}
          </button>

          {historyOpen && (
            <div className="mt-3 space-y-2 max-h-64 overflow-y-auto">
              {eventsLoading ? (
                <div className="flex justify-center py-4"><Spinner className="w-4 h-4 text-gray-500" /></div>
              ) : events.length === 0 ? (
                <p className="text-xs text-gray-600 text-center py-3">אין היסטוריית תקשורת</p>
              ) : (
                events.map((ev) => (
                  <div key={ev.id} className="bg-gray-800/40 rounded-lg px-3 py-2 border border-gray-800/60">
                    <div className="flex items-center gap-2 mb-1">
                      <EventTypeBadge type={ev.event_type} />
                      <span className="text-xs text-gray-500 ml-auto">{fmtDate(ev.created_at)}</span>
                    </div>
                    {ev.subject && (
                      <p className="text-xs text-gray-300 font-medium truncate">{ev.subject}</p>
                    )}
                    {ev.body_text && (
                      <p className="text-xs text-gray-500 line-clamp-2 mt-0.5">{ev.body_text.slice(0, 120)}</p>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-gray-800">
          {!confirmDelete ? (
            <button
              onClick={() => setConfirmDelete(true)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-red-400 bg-red-500/10 hover:bg-red-500/20 transition-colors"
            >
              <Trash2 size={14} />
              מחק ליד
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-red-400">האם אתה בטוח? פעולה זו בלתי הפיכה.</p>
              {deleteError && <p className="text-xs text-red-400">{deleteError}</p>}
              <div className="flex gap-2">
                <button
                  onClick={handleDelete}
                  disabled={deleting}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-red-600 hover:bg-red-700 text-white disabled:opacity-40 transition-colors"
                >
                  {deleting ? <Spinner className="w-3 h-3" /> : <Trash2 size={13} />}
                  {deleting ? 'מוחק…' : 'כן, מחק'}
                </button>
                <button
                  onClick={() => { setConfirmDelete(false); setDeleteError(null); }}
                  className="px-3 py-1.5 rounded-lg text-sm bg-gray-700 hover:bg-gray-600 text-gray-300 transition-colors"
                >
                  ביטול
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ─── Lead Card (card view) ────────────────────────────────────────────────────

function LeadCard({
  lead,
  onClick,
  onDelete,
}: {
  lead: Lead;
  onClick: () => void;
  onDelete: (id: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function handleDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setDeleting(true);
    try {
      await leadsApi.delete(lead.id);
      onDelete(lead.id);
    } catch {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div
      onClick={onClick}
      className="bg-gray-900 border border-gray-800 rounded-xl p-4 cursor-pointer hover:border-gray-600 transition-colors relative group"
    >
      <div className="flex items-start justify-between mb-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-gray-200 truncate">
            {lead.first_name} {lead.last_name || ''}
          </p>
          <p className="text-xs text-gray-500 truncate">{lead.company}</p>
        </div>
        <div onClick={(e) => e.stopPropagation()} className="ml-2 flex-shrink-0">
          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="text-xs text-red-400 hover:text-red-300 disabled:opacity-40"
              >
                {deleting ? <Spinner className="w-3 h-3" /> : '✓'}
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setConfirmDelete(false); }}
                className="text-xs text-gray-500 hover:text-gray-400"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <button
              onClick={handleDelete}
              className="opacity-0 group-hover:opacity-100 p-1 rounded text-gray-600 hover:text-red-400 hover:bg-red-500/10 transition-all"
              title="מחק ליד"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      <p className="text-xs text-gray-500 font-mono truncate mb-3">{lead.email}</p>
      {lead.role && <p className="text-xs text-gray-600 mb-3 truncate">{lead.role}</p>}

      <div className="flex items-center gap-2 flex-wrap">
        <StatusBadge status={lead.status} />
        <TempBadge temp={lead.lead_temperature} />
        <span className={`text-xs font-semibold ml-auto ${
          lead.lead_score >= 71 ? 'text-red-400' :
          lead.lead_score >= 31 ? 'text-amber-400' : 'text-blue-400'
        }`}>
          {lead.lead_score}
        </span>
      </div>

      {lead.email_suppressed && (
        <div className="mt-2 text-xs text-red-400">⛔ מדוכא</div>
      )}
    </div>
  );
}

// ─── Create Lead Modal ────────────────────────────────────────────────────────

type ImportMode = 'single' | 'bulk' | 'excel';

function CreateLeadModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [mode, setMode] = useState<ImportMode>('single');

  // Single
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [role, setRole] = useState('');

  // Bulk CSV
  const [csvText, setCsvText] = useState('');

  // Excel
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [excelRows, setExcelRows] = useState<Array<{
    first_name: string; last_name: string; email: string; company: string; role: string;
  }>>([]);
  const [excelError, setExcelError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const TABS: { key: ImportMode; label: string }[] = [
    { key: 'single', label: 'ליד בודד' },
    { key: 'bulk', label: 'CSV מרובה' },
    { key: 'excel', label: 'קובץ Excel' },
  ];

  async function handleSingle(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      await leadsApi.create({
        first_name: firstName,
        last_name: lastName || undefined,
        email,
        company,
        role: role || undefined,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create lead');
    } finally {
      setLoading(false);
    }
  }

  async function handleBulk(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null); setResult(null);

    const lines = csvText.trim().split('\n').filter(Boolean);
    const items = lines.map((line) => {
      const parts = line.split(',').map((p) => p.trim());
      return {
        first_name: parts[0] ?? '',
        last_name: parts[1] || undefined,
        email: parts[2] ?? '',
        company: parts[3] ?? '',
        role: parts[4] || undefined,
      };
    });

    if (items.some((i) => !i.first_name || !i.email || !i.company)) {
      setError('Each line must have at least: first_name, last_name, email, company');
      setLoading(false);
      return;
    }

    try {
      const res = await leadsApi.bulkCreate(items);
      setResult(`✓ ${res.created} created, ${res.skipped} skipped (duplicates)${res.errors.length ? `, ${res.errors.length} errors` : ''}`);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk import failed');
    } finally {
      setLoading(false);
    }
  }

  function normalizeKey(raw: string) {
    return raw.toLowerCase().trim().replace(/\s+/g, '_');
  }

  async function handleExcelFile(file: File) {
    setExcelError(null);
    setExcelRows([]);
    try {
      const data = await file.arrayBuffer();
      const wb = XLSX.read(data);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
      if (raw.length === 0) { setExcelError('הקובץ ריק'); return; }

      const ALIASES: Record<string, string> = {
        first_name: 'first_name', 'first name': 'first_name', firstname: 'first_name',
        last_name: 'last_name', 'last name': 'last_name', lastname: 'last_name', surname: 'last_name',
        email: 'email', 'email address': 'email', 'e-mail': 'email',
        company: 'company', 'company name': 'company', organization: 'company',
        role: 'role', 'job title': 'role', title: 'role', position: 'role',
      };

      const rows = raw.map((r) => {
        const mapped: Record<string, string> = {};
        for (const [k, v] of Object.entries(r)) {
          const norm = normalizeKey(k);
          const canonical = ALIASES[norm] ?? norm;
          mapped[canonical] = String(v);
        }
        return {
          first_name: mapped.first_name || '',
          last_name: mapped.last_name || '',
          email: mapped.email || '',
          company: mapped.company || '',
          role: mapped.role || '',
        };
      });

      const invalid = rows.filter((r) => !r.first_name || !r.email || !r.company);
      if (invalid.length > 0) {
        setExcelError(`${invalid.length} שורות חסרות שדות חובה (first_name, email, company)`);
      }
      setExcelRows(rows);
    } catch (e) {
      setExcelError(e instanceof Error ? e.message : 'שגיאה בקריאת הקובץ');
    }
  }

  async function handleExcelImport(e: React.FormEvent) {
    e.preventDefault();
    if (excelRows.length === 0) return;
    setLoading(true); setError(null); setResult(null);
    try {
      const items = excelRows.filter((r) => r.first_name && r.email && r.company).map((r) => ({
        first_name: r.first_name,
        last_name: r.last_name || undefined,
        email: r.email,
        company: r.company,
        role: r.role || undefined,
      }));
      const res = await leadsApi.bulkCreate(items);
      setResult(`✓ ${res.created} created, ${res.skipped} skipped${res.errors.length ? `, ${res.errors.length} errors` : ''}`);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="New Lead" onClose={onClose} width="lg">
      {/* Tab switch */}
      <div className="flex bg-gray-800 rounded-lg p-1 mb-5">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => { setMode(key); setError(null); setResult(null); setExcelError(null); }}
            className={`flex-1 py-1.5 rounded-md text-sm font-medium transition-colors ${
              mode === key ? 'bg-gray-700 text-white' : 'text-gray-500 hover:text-gray-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'single' && (
        <form onSubmit={handleSingle} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="First Name" required>
              <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Alex" required />
            </Field>
            <Field label="Last Name">
              <Input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Johnson" />
            </Field>
          </div>
          <Field label="Email" required>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="alex@company.com" required />
          </Field>
          <Field label="Company" required>
            <Input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Acme Inc." required />
          </Field>
          <Field label="Role">
            <Input value={role} onChange={(e) => setRole(e.target.value)} placeholder="VP of Engineering" />
          </Field>
          {error && <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>}
          <SubmitButton loading={loading}>Create Lead</SubmitButton>
        </form>
      )}

      {mode === 'bulk' && (
        <form onSubmit={handleBulk} className="space-y-4">
          <Field
            label="CSV — one lead per line"
            required
            hint="Format: first_name, last_name, email, company, role (role is optional)"
          >
            <Textarea
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              rows={10}
              placeholder={`Alex, Johnson, alex@acme.com, Acme Inc., VP Engineering\nSam, Lee, sam@beta.io, Beta Corp, CTO\nJordan, , jordan@gamma.co, Gamma Ltd,`}
              required
            />
          </Field>
          {error && <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>}
          {result && <p className="text-sm text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">{result}</p>}
          <SubmitButton loading={loading}>Import Leads</SubmitButton>
        </form>
      )}

      {mode === 'excel' && (
        <form onSubmit={handleExcelImport} className="space-y-4">
          <div>
            <p className="text-xs text-gray-500 mb-3">
              העלה קובץ Excel (.xlsx / .xls). עמודות נדרשות: <span className="text-gray-300">first_name, email, company</span>. אופציונלי: last_name, role.
            </p>
            <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-700 rounded-xl p-8 cursor-pointer hover:border-indigo-500 transition-colors">
              <span className="text-2xl">📊</span>
              <span className="text-sm text-gray-400">
                {excelFile ? excelFile.name : 'לחץ לבחירת קובץ Excel'}
              </span>
              <span className="text-xs text-gray-600">.xlsx, .xls</span>
              <input
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) { setExcelFile(f); handleExcelFile(f); }
                }}
              />
            </label>
          </div>

          {excelError && (
            <p className="text-sm text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
              ⚠ {excelError}
            </p>
          )}

          {excelRows.length > 0 && (
            <div>
              <p className="text-xs text-gray-500 mb-2">{excelRows.length} שורות זוהו:</p>
              <div className="bg-gray-800 rounded-lg overflow-auto max-h-48">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-700">
                      {['first_name', 'last_name', 'email', 'company', 'role'].map((h) => (
                        <th key={h} className="text-left px-3 py-2 text-gray-500">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {excelRows.slice(0, 10).map((r, i) => (
                      <tr key={i} className={`border-b border-gray-700/50 ${!r.first_name || !r.email || !r.company ? 'text-red-400' : 'text-gray-300'}`}>
                        <td className="px-3 py-1.5">{r.first_name || '⚠'}</td>
                        <td className="px-3 py-1.5">{r.last_name}</td>
                        <td className="px-3 py-1.5">{r.email || '⚠'}</td>
                        <td className="px-3 py-1.5">{r.company || '⚠'}</td>
                        <td className="px-3 py-1.5">{r.role}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {excelRows.length > 10 && (
                  <p className="text-xs text-gray-600 px-3 py-2">… ו-{excelRows.length - 10} שורות נוספות</p>
                )}
              </div>
            </div>
          )}

          {error && <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>}
          {result && <p className="text-sm text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">{result}</p>}

          <SubmitButton loading={loading}>
            {excelRows.length > 0 ? `ייבא ${excelRows.filter(r => r.first_name && r.email && r.company).length} לידים` : 'ייבא'}
          </SubmitButton>
        </form>
      )}
    </Modal>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

type ViewMode = 'table' | 'cards';

export default function Leads() {
  const [all, setAll] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [tempFilter, setTempFilter] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('cards');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setAll(await leadsApi.list()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Failed to load leads'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return all.filter((l) => {
      if (statusFilter && l.status !== statusFilter) return false;
      if (tempFilter && l.lead_temperature !== tempFilter) return false;
      if (q) {
        const hay = `${l.first_name} ${l.last_name} ${l.email} ${l.company}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [all, search, statusFilter, tempFilter]);

  function handleLeadDeleted() {
    load();
    setSelectedLead(null);
  }

  function handleCardDelete(id: string) {
    setAll((prev) => prev.filter((l) => l.id !== id));
  }

  if (loading) return <LoadingState label="Loading leads…" />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <>
      <div className="space-y-4">
        {/* Filters row */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
            <input
              type="text"
              placeholder="Search name, email, company…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
          >
            <option value="">All Statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select
            value={tempFilter}
            onChange={(e) => setTempFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
          >
            <option value="">All Temperatures</option>
            {TEMPERATURES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>

          <p className="text-sm text-gray-500">{filtered.length} / {all.length}</p>

          {/* View toggle */}
          <div className="flex items-center bg-gray-900 border border-gray-700 rounded-lg p-0.5">
            <button
              onClick={() => setViewMode('table')}
              className={`p-1.5 rounded-md transition-colors ${viewMode === 'table' ? 'bg-gray-700 text-white' : 'text-gray-500 hover:text-gray-300'}`}
              title="תצוגת טבלה"
            >
              <LayoutList size={14} />
            </button>
            <button
              onClick={() => setViewMode('cards')}
              className={`p-1.5 rounded-md transition-colors ${viewMode === 'cards' ? 'bg-gray-700 text-white' : 'text-gray-500 hover:text-gray-300'}`}
              title="תצוגת כרטיסיות"
            >
              <LayoutGrid size={14} />
            </button>
          </div>

          <button onClick={load} className="p-2 text-gray-400 hover:text-gray-200 hover:bg-gray-800 rounded-lg transition-colors">
            <RefreshCw size={14} />
          </button>
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
          >
            <Plus size={15} />
            New Lead
          </button>
        </div>

        {/* Content */}
        {filtered.length === 0 ? (
          <EmptyState label={all.length === 0 ? 'No leads yet — click New Lead to add one' : 'No leads match your filters'} />
        ) : viewMode === 'table' ? (
          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">ID</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Name</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Email</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Company</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Role</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                    <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Score</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Temp</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Suppressed</th>
                    <th className="px-4 py-3"></th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((l) => (
                    <tr
                      key={l.id}
                      onClick={() => setSelectedLead(l)}
                      className="border-b border-gray-800/50 hover:bg-gray-800/40 transition-colors cursor-pointer group"
                    >
                      <td className="px-4 py-3 text-gray-600 font-mono text-xs">{l.id.slice(-8)}</td>
                      <td className="px-4 py-3 font-medium text-gray-200">{l.first_name} {l.last_name}</td>
                      <td className="px-4 py-3 text-gray-400 font-mono text-xs">{l.email}</td>
                      <td className="px-4 py-3 text-gray-300">{l.company}</td>
                      <td className="px-4 py-3 text-gray-400">{l.role ?? '—'}</td>
                      <td className="px-4 py-3"><StatusBadge status={l.status} /></td>
                      <td className="px-4 py-3 text-right">
                        <span className={
                          l.lead_score >= 71 ? 'text-red-400 font-semibold' :
                          l.lead_score >= 31 ? 'text-amber-400 font-semibold' :
                          'text-blue-400'
                        }>{l.lead_score}</span>
                      </td>
                      <td className="px-4 py-3"><TempBadge temp={l.lead_temperature} /></td>
                      <td className="px-4 py-3">
                        {l.email_suppressed
                          ? <Badge variant="red">suppressed</Badge>
                          : <span className="text-gray-600 text-xs">—</span>}
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (window.confirm(`מחק את ${l.first_name} ${l.last_name}?`)) {
                              await leadsApi.delete(l.id);
                              load();
                            }
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded text-gray-600 hover:text-red-400 hover:bg-red-500/10 transition-all"
                          title="מחק ליד"
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((l) => (
              <LeadCard
                key={l.id}
                lead={l}
                onClick={() => setSelectedLead(l)}
                onDelete={handleCardDelete}
              />
            ))}
          </div>
        )}
      </div>

      {showCreate && (
        <CreateLeadModal onClose={() => setShowCreate(false)} onCreated={load} />
      )}

      {selectedLead && (
        <LeadDetailModal
          lead={selectedLead}
          onClose={() => setSelectedLead(null)}
          onDeleted={handleLeadDeleted}
          onUpdated={load}
        />
      )}
    </>
  );
}
