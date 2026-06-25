import { useEffect, useState, useCallback, useMemo } from 'react';
import { RefreshCw, CheckCircle, Send, XCircle, Eye, Pencil, Save, X, SendHorizonal, RotateCcw, BookMarked } from 'lucide-react';
import { drafts as draftsApi, playbook as playbookApi } from '../lib/api';
import type { Draft } from '../lib/types';
import { DraftStatusBadge, Badge } from '../components/Badge';
import { LoadingState, ErrorState, EmptyState, Spinner } from '../components/States';
import Modal from '../components/Modal';
import EmailPreview from '../components/EmailPreview';

function fmt(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const STATUS_OPTIONS = ['pending', 'approved', 'sending', 'sent', 'failed', 'cancelled'];
const TYPE_OPTIONS = ['campaign', 'reply'];

export default function Drafts() {
  const [all, setAll] = useState<Draft[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [acting, setActing] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedDraft, setSelectedDraft] = useState<Draft | null>(null);
  const [sendingAll, setSendingAll] = useState(false);
  const [sendAllMsg, setSendAllMsg] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);

  // Edit state
  const [editMode, setEditMode] = useState(false);
  const [editSubject, setEditSubject] = useState('');
  const [editBody, setEditBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Body view mode: 'text' = plain, 'preview' = HTML render
  const [bodyView, setBodyView] = useState<'text' | 'preview'>('text');

  // Playbook state
  const [availableCases, setAvailableCases] = useState<{ id: string; title: string }[]>([]);
  const [savingPlaybook, setSavingPlaybook] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      setAll(await draftsApi.list());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load drafts');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Campaign sequence drafts (step 2+) are auto-approved and handled by the scheduler.
  // They are shown in the Campaign Dashboard instead of here.
  const isAutoSequence = (d: Draft) =>
    d.draft_type === 'campaign' && (d.campaign_step?.step_number ?? 1) > 1;

  const filtered = useMemo(() => {
    return all.filter((d) => {
      if (isAutoSequence(d)) return false;
      if (statusFilter && d.status !== statusFilter) return false;
      if (typeFilter && d.draft_type !== typeFilter) return false;
      return true;
    });
  }, [all, statusFilter, typeFilter]);

  const hiddenSequenceCount = useMemo(
    () => all.filter(isAutoSequence).length,
    [all]
  );

  function openDraft(d: Draft) {
    setSelectedDraft(d);
    setEditMode(false);
    setBodyView('text');
    setSaveError(null);
    if (d.draft_type === 'reply') {
      playbookApi.list({ status: 'approved' }).then(cases =>
        setAvailableCases(cases.map(c => ({ id: c.id, title: c.title })))
      ).catch(() => {});
    }
  }

  async function changePlaybook(caseId: string | null) {
    if (!selectedDraft) return;
    setSavingPlaybook(true);
    try {
      const updated = await draftsApi.update(selectedDraft.id, { playbook_case_id: caseId });
      setSelectedDraft(updated);
      setAll(prev => prev.map(d => d.id === updated.id ? updated : d));
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'שגיאה בשינוי playbook');
    } finally {
      setSavingPlaybook(false);
    }
  }

  function startEdit(d: Draft) {
    setEditSubject(d.subject || '');
    setEditBody(d.body || '');
    setEditMode(true);
    setSaveError(null);
  }

  async function saveEdit() {
    if (!selectedDraft) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await draftsApi.update(selectedDraft.id, {
        subject: editSubject,
        body: editBody,
      });
      setSelectedDraft(updated);
      setAll((prev) => prev.map((d) => d.id === updated.id ? updated : d));
      setEditMode(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'שמירה נכשלה');
    } finally {
      setSaving(false);
    }
  }

  async function doAction(id: string, action: 'approve' | 'send' | 'cancel') {
    setActing((prev) => ({ ...prev, [id]: action }));
    setActionError(null);
    try {
      if (action === 'approve') await draftsApi.approve(id);
      else if (action === 'send') await draftsApi.send(id);
      else await draftsApi.cancel(id);
      setSelectedDraft(null);
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : `Action failed: ${action}`);
    } finally {
      setActing((prev) => { const n = { ...prev }; delete n[id]; return n; });
    }
  }

  const approvedCount = useMemo(() => all.filter((d) => d.status === 'approved').length, [all]);

  async function regenerate() {
    if (!selectedDraft) return;
    setRegenerating(true);
    setRegenError(null);
    try {
      await draftsApi.regenerate(selectedDraft.id);
      setSelectedDraft(null);
      await load();
    } catch (e) {
      setRegenError(e instanceof Error ? e.message : 'שגיאה ביצירה מחדש');
    } finally {
      setRegenerating(false);
    }
  }

  async function sendAll() {
    if (!window.confirm(`שליחת כל ${approvedCount} הדראפטים שאושרו. להמשיך?`)) return;
    setSendingAll(true);
    setSendAllMsg(null);
    try {
      const result = await draftsApi.sendAll();
      setSendAllMsg(`נשלחו ${result.sent} מתוך ${result.total} דראפטים${result.failed > 0 ? ` (${result.failed} נכשלו)` : ''}`);
      await load();
    } catch (e) {
      setSendAllMsg(e instanceof Error ? e.message : 'Send All failed');
    } finally {
      setSendingAll(false);
    }
  }

  if (loading) return <LoadingState label="Loading drafts…" />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
        >
          <option value="">All Statuses</option>
          {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
        >
          <option value="">All Types</option>
          {TYPE_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <p className="text-sm text-gray-500 ml-auto">{filtered.length} / {all.length} drafts</p>
        {approvedCount > 0 && (
          <button
            onClick={sendAll}
            disabled={sendingAll}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 disabled:opacity-40 transition-colors"
          >
            {sendingAll ? <Spinner className="w-4 h-4" /> : <SendHorizonal size={14} />}
            Send All ({approvedCount})
          </button>
        )}
        <button
          onClick={load}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
        >
          <RefreshCw size={14} />
        </button>
      </div>


      {sendAllMsg && (
        <div className={`rounded-lg px-4 py-3 text-sm ${
          sendAllMsg.includes('נכשלו') || sendAllMsg.includes('failed')
            ? 'bg-amber-500/10 border border-amber-500/30 text-amber-400'
            : 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-400'
        }`}>
          {sendAllMsg}
        </div>
      )}

      {actionError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-sm text-red-400">
          {actionError}
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState label="No drafts match your filters" />
      ) : (
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800">
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Subject</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Lead Email</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Type</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Sent</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((d) => {
                  const isActing = !!acting[d.id];
                  return (
                    <tr
                      key={d.id}
                      onClick={() => openDraft(d)}
                      className="border-b border-gray-800/50 hover:bg-gray-800/40 transition-colors cursor-pointer"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Eye size={13} className="text-gray-600 flex-shrink-0" />
                          <p className="font-medium text-gray-200 truncate max-w-[200px]">{d.subject}</p>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-400 text-xs font-mono max-w-[180px] truncate">
                        {d.lead?.email ?? d.lead_id?.slice(-8) ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <DraftStatusBadge status={d.status} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={d.draft_type === 'reply' ? 'indigo' : 'gray'}>
                            {d.draft_type}
                          </Badge>
                          {d.playbook_case && (
                            <span title={d.playbook_case.title}>
                              <BookMarked size={12} className="text-indigo-400 flex-shrink-0" />
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-400 text-xs whitespace-nowrap">{fmt(d.sent_at)}</td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1">
                          {d.status === 'pending' && (
                            <>
                              <button
                                onClick={() => { openDraft(d); startEdit(d); }}
                                className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-gray-700/50 text-gray-400 hover:bg-gray-700 transition-colors"
                                title="ערוך טיוטה"
                              >
                                <Pencil size={11} />
                              </button>
                              <button
                                onClick={() => doAction(d.id, 'approve')}
                                disabled={isActing}
                                className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 disabled:opacity-40 transition-colors"
                              >
                                {isActing && acting[d.id] === 'approve'
                                  ? <Spinner className="w-3 h-3" />
                                  : <CheckCircle size={12} />}
                                Approve
                              </button>
                            </>
                          )}
                          {d.status === 'approved' && (
                            <button
                              onClick={() => doAction(d.id, 'send')}
                              disabled={isActing}
                              className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 disabled:opacity-40 transition-colors"
                            >
                              {isActing && acting[d.id] === 'send'
                                ? <Spinner className="w-3 h-3" />
                                : <Send size={12} />}
                              Send
                            </button>
                          )}
                          {(d.status === 'pending' || d.status === 'approved') && (
                            <button
                              onClick={() => doAction(d.id, 'cancel')}
                              disabled={isActing}
                              className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-red-600/10 text-red-400 hover:bg-red-600/20 disabled:opacity-40 transition-colors"
                            >
                              {isActing && acting[d.id] === 'cancel'
                                ? <Spinner className="w-3 h-3" />
                                : <XCircle size={12} />}
                              Cancel
                            </button>
                          )}
                          {!['pending', 'approved'].includes(d.status) && (
                            <span className="text-gray-600 text-xs">—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Draft preview / edit modal */}
      {selectedDraft && (
        <Modal
          title={editMode ? 'עריכת טיוטה' : 'תצוגה מקדימה'}
          onClose={() => { setSelectedDraft(null); setEditMode(false); }}
          width="lg"
        >
          <div className="space-y-4">
            {/* Metadata row */}
            <div className="flex flex-wrap gap-3 items-center">
              <DraftStatusBadge status={selectedDraft.status} />
              <Badge variant={selectedDraft.draft_type === 'reply' ? 'indigo' : 'gray'}>
                {selectedDraft.draft_type}
              </Badge>
              <span className="text-xs text-gray-500 font-mono ml-auto">
                lead: {selectedDraft.lead_id?.slice(-8) ?? '—'}
              </span>
              {selectedDraft.status === 'pending' && !editMode && (
                <button
                  onClick={() => startEdit(selectedDraft)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs bg-gray-700 hover:bg-gray-600 text-gray-300 transition-colors"
                >
                  <Pencil size={11} />
                  ערוך
                </button>
              )}
            </div>

            {/* Playbook row — reply drafts only */}
            {selectedDraft.draft_type === 'reply' && (
              <div className="flex items-center gap-3 py-2 px-3 rounded-lg bg-gray-800/60 border border-gray-700/50">
                <BookMarked size={14} className="text-indigo-400 flex-shrink-0" />
                <span className="text-xs text-gray-400 font-medium w-16 flex-shrink-0">Playbook</span>
                {selectedDraft.status === 'pending' ? (
                  <select
                    value={selectedDraft.playbook_case_id ?? ''}
                    onChange={e => changePlaybook(e.target.value || null)}
                    disabled={savingPlaybook}
                    className="flex-1 px-2 py-1 rounded bg-gray-900 border border-gray-700 text-xs text-gray-200 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
                  >
                    <option value="">— None —</option>
                    {availableCases.map(c => (
                      <option key={c.id} value={c.id}>{c.title}</option>
                    ))}
                  </select>
                ) : (
                  <span className={`text-xs ${selectedDraft.playbook_case ? 'text-indigo-400 font-medium' : 'text-gray-600'}`}>
                    {selectedDraft.playbook_case ? selectedDraft.playbook_case.title : 'None matched'}
                  </span>
                )}
              </div>
            )}

            {/* Subject */}
            <div>
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Subject</p>
              {editMode ? (
                <input
                  value={editSubject}
                  onChange={(e) => setEditSubject(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-indigo-500 text-sm text-gray-200 focus:outline-none"
                />
              ) : (
                <p className="text-sm text-gray-200 bg-gray-800 rounded-lg px-3 py-2">
                  {selectedDraft.subject || '—'}
                </p>
              )}
            </div>

            {/* Body */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Body</p>
                {!editMode && (
                  <div className="flex gap-1 bg-gray-800 rounded-lg p-0.5">
                    <button
                      onClick={() => setBodyView('text')}
                      className={`px-2.5 py-1 rounded-md text-xs transition-colors ${bodyView === 'text' ? 'bg-gray-700 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`}
                    >
                      Text
                    </button>
                    <button
                      onClick={() => setBodyView('preview')}
                      className={`px-2.5 py-1 rounded-md text-xs transition-colors ${bodyView === 'preview' ? 'bg-gray-700 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`}
                    >
                      Preview
                    </button>
                  </div>
                )}
              </div>
              {editMode ? (
                <textarea
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  rows={10}
                  className="w-full px-3 py-3 rounded-lg bg-gray-800 border border-indigo-500 text-sm text-gray-200 focus:outline-none resize-vertical leading-relaxed font-sans"
                />
              ) : bodyView === 'preview' ? (
                <EmailPreview body={selectedDraft.body || ''} className="border border-gray-700" />
              ) : (
                <pre className="text-sm text-gray-200 bg-gray-800 rounded-lg px-3 py-3 whitespace-pre-wrap font-sans leading-relaxed max-h-80 overflow-y-auto">
                  {selectedDraft.body || '—'}
                </pre>
              )}
            </div>

            {/* Dates */}
            {!editMode && (selectedDraft.scheduled_at || selectedDraft.sent_at) && (
              <div className="flex gap-6 text-xs text-gray-500">
                {selectedDraft.scheduled_at && (
                  <span>Scheduled: {fmt(selectedDraft.scheduled_at)}</span>
                )}
                {selectedDraft.sent_at && (
                  <span>Sent: {fmt(selectedDraft.sent_at)}</span>
                )}
              </div>
            )}

            {saveError && (
              <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                {saveError}
              </p>
            )}

            {regenError && (
              <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                {regenError}
              </p>
            )}

            {/* Actions */}
            <div className="flex gap-2 pt-2 border-t border-gray-800 flex-wrap">
              {editMode ? (
                <>
                  <button
                    onClick={saveEdit}
                    disabled={saving}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 disabled:opacity-40 transition-colors"
                  >
                    {saving ? <Spinner className="w-3 h-3" /> : <Save size={14} />}
                    {saving ? 'שומר…' : 'שמור'}
                  </button>
                  <button
                    onClick={() => { setEditMode(false); setSaveError(null); }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-gray-700 text-gray-300 hover:bg-gray-600 transition-colors"
                  >
                    <X size={14} />
                    ביטול
                  </button>
                </>
              ) : (
                <>
                  {(selectedDraft.status === 'pending' || selectedDraft.status === 'approved') && (
                    <>
                      {selectedDraft.status === 'pending' && (
                        <button
                          onClick={() => doAction(selectedDraft.id, 'approve')}
                          disabled={!!acting[selectedDraft.id]}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 disabled:opacity-40 transition-colors"
                        >
                          <CheckCircle size={14} />
                          Approve
                        </button>
                      )}
                      {selectedDraft.status === 'approved' && (
                        <button
                          onClick={() => doAction(selectedDraft.id, 'send')}
                          disabled={!!acting[selectedDraft.id]}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 disabled:opacity-40 transition-colors"
                        >
                          <Send size={14} />
                          Send
                        </button>
                      )}
                      <button
                        onClick={() => doAction(selectedDraft.id, 'cancel')}
                        disabled={!!acting[selectedDraft.id]}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-red-600/10 text-red-400 hover:bg-red-600/20 disabled:opacity-40 transition-colors"
                      >
                        <XCircle size={14} />
                        Cancel
                      </button>
                    </>
                  )}
                  {selectedDraft.draft_type === 'reply' && selectedDraft.source_event_id && (
                    <button
                      onClick={regenerate}
                      disabled={regenerating}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-amber-600/15 text-amber-400 hover:bg-amber-600/25 disabled:opacity-40 transition-colors ml-auto"
                      title="בטל טיוטה זו וצור תגובה חדשה"
                    >
                      {regenerating ? <Spinner className="w-3 h-3" /> : <RotateCcw size={14} />}
                      {regenerating ? 'יוצר…' : 'צור תגובה חדשה'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
