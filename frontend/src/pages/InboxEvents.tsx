import { useEffect, useState, useCallback, useRef } from 'react';
import { RefreshCw, RotateCcw, Trash2, X, Lock } from 'lucide-react';
import { inbox } from '../lib/api';
import type { EmailEvent } from '../lib/types';
import { EventTypeBadge, ClassificationBadge, Badge } from '../components/Badge';
import { LoadingState, ErrorState, EmptyState, Spinner } from '../components/States';

const PIN_STORAGE_KEY = 'tcla_settings_pin';
const DEFAULT_PIN = '1234';

function getStoredPin() {
  return localStorage.getItem(PIN_STORAGE_KEY) || DEFAULT_PIN;
}

function fmt(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const EVENT_TYPES = ['reply', 'bounce', 'out_of_office', 'sent'];

// ── PIN Dialog ────────────────────────────────────────────────────────────────

function PinDialog({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const [digits, setDigits] = useState(['', '', '', '']);
  const [error, setError] = useState('');
  const refs = [
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
  ];

  useEffect(() => { refs[0].current?.focus(); }, []);

  function handleDigit(idx: number, val: string) {
    const d = val.replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[idx] = d;
    setDigits(next);
    setError('');
    if (d && idx < 3) refs[idx + 1].current?.focus();
    if (d && idx === 3) verify([...next.slice(0, 3), d].join(''));
  }

  function handleKey(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) refs[idx - 1].current?.focus();
    if (e.key === 'Enter') verify(digits.join(''));
    if (e.key === 'Escape') onCancel();
  }

  function verify(pin: string) {
    if (pin.length < 4) return;
    if (pin === getStoredPin()) {
      onConfirm();
    } else {
      setError('PIN שגוי');
      setDigits(['', '', '', '']);
      setTimeout(() => refs[0].current?.focus(), 50);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onCancel}>
      <div className="bg-gray-900 border border-gray-700 rounded-2xl p-8 w-full max-w-xs text-center shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="w-10 h-10 rounded-xl bg-red-600/20 flex items-center justify-center mx-auto mb-4">
          <Lock size={18} className="text-red-400" />
        </div>
        <h2 className="text-sm font-semibold text-white mb-1">אישור PIN לניקוי Inbox</h2>
        <p className="text-xs text-gray-500 mb-5">הכנס קוד PIN לאישור מחיקה</p>
        <div className="flex justify-center gap-3 mb-4">
          {digits.map((d, i) => (
            <input
              key={i}
              ref={refs[i]}
              type="password"
              inputMode="numeric"
              maxLength={1}
              value={d}
              onChange={(e) => handleDigit(i, e.target.value)}
              onKeyDown={(e) => handleKey(i, e)}
              className="w-11 h-13 text-center text-lg font-bold bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
            />
          ))}
        </div>
        {error && <p className="text-xs text-red-400 mb-2">{error}</p>}
        <button onClick={onCancel} className="text-xs text-gray-600 hover:text-gray-400 transition-colors mt-1">ביטול</button>
      </div>
    </div>
  );
}

// ── Thread Email Modal ────────────────────────────────────────────────────────

function ThreadModal({ ev, onClose }: { ev: EmailEvent; onClose: () => void }) {
  const [thread, setThread] = useState<EmailEvent[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!ev.lead_id) {
      setThread([ev]);
      return;
    }
    setLoading(true);
    inbox.events({ lead_id: ev.lead_id, limit: '100' })
      .then((evs) => setThread(evs.length > 0 ? evs.slice().reverse() : [ev]))
      .catch(() => setThread([ev]))
      .finally(() => setLoading(false));
  }, [ev.id, ev.lead_id]);

  const leadName = ev.lead
    ? `${ev.lead.first_name} ${ev.lead.last_name ?? ''}`.trim()
    : ev.from_email ?? 'Unmatched';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-gray-900 border border-gray-700 rounded-2xl w-full max-w-2xl max-h-[88vh] flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-800">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-gray-100">
              שיחה עם {leadName}
            </p>
            <p className="text-xs text-gray-500 mt-0.5">
              {thread.length} הודעות
              {ev.campaign_id && <span className="ml-2">· קמפיין: …{ev.campaign_id.slice(-6)}</span>}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-gray-500 hover:text-gray-300 hover:bg-gray-800 transition-colors flex-shrink-0">
            <X size={16} />
          </button>
        </div>

        {/* Thread */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading ? (
            <div className="flex justify-center py-8"><Spinner className="w-5 h-5 text-gray-500" /></div>
          ) : thread.map((item) => {
            const isActive = item.id === ev.id;
            const isSent = item.event_type === 'sent';
            return (
              <div
                key={item.id}
                className={`rounded-xl border px-4 py-3 ${
                  isActive
                    ? 'border-indigo-500/50 bg-indigo-600/5'
                    : isSent
                    ? 'border-gray-700 bg-gray-800/30'
                    : 'border-gray-800 bg-gray-900'
                }`}
              >
                <div className="flex items-center gap-2 mb-2">
                  <EventTypeBadge type={item.event_type} />
                  {item.ai_classification && (
                    <ClassificationBadge classification={item.ai_classification} />
                  )}
                  <span className="ml-auto text-xs text-gray-500">{fmt(item.created_at)}</span>
                </div>
                <p className="text-xs text-gray-400 mb-1">
                  {isSent
                    ? <span>To: <span className="text-gray-300 font-mono">{item.to_email ?? '—'}</span></span>
                    : <span>From: <span className="text-gray-300 font-mono">{item.from_email ?? '—'}</span></span>}
                </p>
                {item.subject && (
                  <p className="text-sm font-medium text-gray-200 mb-2">{item.subject}</p>
                )}
                {item.body_text ? (
                  <pre className="text-xs text-gray-300 bg-gray-950 border border-gray-800 rounded-lg px-3 py-2.5 whitespace-pre-wrap font-sans leading-relaxed max-h-48 overflow-y-auto">
                    {item.body_text}
                  </pre>
                ) : (
                  <p className="text-xs text-gray-600 italic">אין תוכן</p>
                )}
                {item.classification_reason && (
                  <p className="text-xs text-amber-300/70 mt-2 bg-amber-500/5 rounded px-2 py-1">
                    AI: {item.classification_reason}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function InboxEvents() {
  const [events, setEvents] = useState<EmailEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('reply');
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<EmailEvent | null>(null);
  const [showPinDialog, setShowPinDialog] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string> = { limit: '100' };
      if (typeFilter) params.event_type = typeFilter;
      setEvents(await inbox.events(params));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load inbox events');
    } finally {
      setLoading(false);
    }
  }, [typeFilter]);

  useEffect(() => { load(); }, [load]);

  async function resetInbox() {
    setResetting(true);
    setSyncMsg(null);
    try {
      await inbox.reset();
      setSyncMsg('Inbox cleared — sync checkpoint reset to now');
      await load();
    } catch (e) {
      setSyncMsg(e instanceof Error ? e.message : 'Reset failed');
    } finally {
      setResetting(false);
    }
  }

  async function syncInbox() {
    setSyncing(true);
    setSyncMsg(null);
    try {
      await inbox.sync();
      setSyncMsg('Inbox sync triggered successfully');
      await load();
    } catch (e) {
      setSyncMsg(e instanceof Error ? e.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
        >
          <option value="">All Types</option>
          {EVENT_TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
        </select>
        <p className="text-sm text-gray-500">{events.length} events</p>
        <div className="flex items-center gap-2 ml-auto">
          <button
            onClick={() => setShowPinDialog(true)}
            disabled={resetting || syncing}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm bg-red-600/20 text-red-400 hover:bg-red-600/30 disabled:opacity-40 transition-colors"
          >
            {resetting ? <Spinner className="w-4 h-4" /> : <Trash2 size={14} />}
            Clear All
          </button>
          <button
            onClick={syncInbox}
            disabled={syncing || resetting}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 disabled:opacity-40 transition-colors"
          >
            {syncing ? <Spinner className="w-4 h-4" /> : <RotateCcw size={14} />}
            Sync Inbox
          </button>
          <button
            onClick={load}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {syncMsg && (
        <div className={`rounded-lg px-4 py-3 text-sm ${
          syncMsg.includes('success') || syncMsg.includes('cleared')
            ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-400'
            : 'bg-red-500/10 border border-red-500/30 text-red-400'
        }`}>
          {syncMsg}
        </div>
      )}

      {loading ? (
        <LoadingState label="Loading inbox events…" />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : events.length === 0 ? (
        <EmptyState label="No events found" />
      ) : (
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800">
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Subject</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">From</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Type</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Lead</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Classification</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Confidence</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Date</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => setSelectedEvent(ev)}
                    className="border-b border-gray-800/50 hover:bg-gray-800/40 transition-colors cursor-pointer"
                  >
                    <td className="px-4 py-3">
                      <p className="text-gray-200 truncate max-w-[180px]">{ev.subject ?? '(no subject)'}</p>
                    </td>
                    <td className="px-4 py-3 text-gray-400 text-xs font-mono">{ev.from_email ?? '—'}</td>
                    <td className="px-4 py-3">
                      <EventTypeBadge type={ev.event_type} />
                    </td>
                    <td className="px-4 py-3 text-gray-500 text-xs font-mono">
                      {ev.lead_id ? ev.lead_id.slice(-8) : <span className="text-red-400/70">unmatched</span>}
                    </td>
                    <td className="px-4 py-3">
                      <ClassificationBadge classification={ev.ai_classification} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {ev.ai_confidence != null ? (
                        <span className={ev.ai_confidence >= 0.85 ? 'text-emerald-400' : 'text-amber-400'}>
                          {(ev.ai_confidence * 100).toFixed(0)}%
                        </span>
                      ) : (
                        <span className="text-gray-600">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {ev.classification_status ? (
                        <Badge variant={
                          ev.classification_status === 'classified' ? 'green' :
                          ev.classification_status === 'needs_review' ? 'amber' :
                          ev.classification_status === 'failed' ? 'red' : 'gray'
                        }>
                          {ev.classification_status}
                        </Badge>
                      ) : (
                        <span className="text-gray-600 text-xs">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-gray-500 text-xs whitespace-nowrap">
                      {fmt(ev.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selectedEvent && <ThreadModal ev={selectedEvent} onClose={() => setSelectedEvent(null)} />}

      {showPinDialog && (
        <PinDialog
          onConfirm={() => { setShowPinDialog(false); resetInbox(); }}
          onCancel={() => setShowPinDialog(false)}
        />
      )}
    </div>
  );
}
