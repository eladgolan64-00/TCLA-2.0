import { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus, RefreshCw, Users, Layers, StickyNote, CheckCircle, Clock, ChevronDown, ChevronUp } from 'lucide-react';
import { campaigns as campaignsApi, templates as templatesApi, leads as leadsApi } from '../lib/api';
import type { Campaign, Template, Lead, SequenceQueueDraft } from '../lib/types';
import { CampaignStatusBadge, StatusBadge, TempBadge } from '../components/Badge';
import { LoadingState, ErrorState, Spinner } from '../components/States';
import Modal, { Field, Select, Input, SubmitButton } from '../components/Modal';

// ─── Add Step Modal ───────────────────────────────────────────────────────────

function AddStepModal({
  campaignId,
  existingStepCount,
  onClose,
  onDone,
}: {
  campaignId: string;
  existingStepCount: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [templateList, setTemplateList] = useState<Template[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [stepNumber, setStepNumber] = useState(existingStepCount + 1);
  const [delayDays, setDelayDays] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    templatesApi.list().then(setTemplateList).catch(() => {});
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!templateId) { setError('Please select a template'); return; }
    setLoading(true);
    setError(null);
    try {
      await campaignsApi.addStep(campaignId, {
        step_number: stepNumber,
        template_id: templateId,
        delay_days: delayDays,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add step');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="Add Campaign Step" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Template" required>
          <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} required>
            <option value="">— Select a template —</option>
            {templateList.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </Select>
          {templateList.length === 0 && (
            <p className="text-xs text-amber-400 mt-1">No templates found — create one first on the Templates page.</p>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Step Number" required>
            <Input
              type="number"
              min={1}
              value={stepNumber}
              onChange={(e) => setStepNumber(Number(e.target.value))}
              required
            />
          </Field>
          <Field label="Delay (days from previous)" hint="0 = send immediately">
            <Input
              type="number"
              min={0}
              value={delayDays}
              onChange={(e) => setDelayDays(Number(e.target.value))}
            />
          </Field>
        </div>

        {error && (
          <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>
        )}
        <SubmitButton loading={loading}>Add Step</SubmitButton>
      </form>
    </Modal>
  );
}

// ─── Attach Leads Modal ───────────────────────────────────────────────────────

function AttachLeadsModal({
  campaignId,
  alreadyAttached,
  onClose,
  onDone,
}: {
  campaignId: string;
  alreadyAttached: Set<string>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [allLeads, setAllLeads] = useState<Lead[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    leadsApi.list()
      .then((ls) => setAllLeads(ls.filter((l) => !alreadyAttached.has(l.id))))
      .catch(() => {})
      .finally(() => setFetching(false));
  }, [alreadyAttached]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async function handleAttach() {
    if (selected.size === 0) return;
    setLoading(true);
    setError(null);
    try {
      const result = await campaignsApi.attachLeads(campaignId, [...selected]) as {
        attached?: number; skipped?: number; errors?: { lead_id: string; reason: string }[];
      };
      const attached = result?.attached ?? selected.size;
      const errors = result?.errors ?? [];
      if (errors.length > 0) {
        setError(`${attached} attached, ${errors.length} failed: ${errors[0].reason}`);
      } else {
        onDone();
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach leads');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="Attach Leads to Campaign" onClose={onClose} width="lg">
      <div className="space-y-4">
        {fetching ? (
          <div className="flex justify-center py-8"><Spinner className="w-5 h-5 text-gray-400" /></div>
        ) : allLeads.length === 0 ? (
          <p className="text-sm text-gray-500 text-center py-8">
            All existing leads are already attached, or no leads exist yet.
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-gray-500">{selected.size} selected of {allLeads.length} available</p>
              <button
                onClick={() => setSelected(selected.size === allLeads.length ? new Set() : new Set(allLeads.map(l => l.id)))}
                className="text-xs text-indigo-400 hover:text-indigo-300"
              >
                {selected.size === allLeads.length ? 'Deselect all' : 'Select all'}
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-800 divide-y divide-gray-800">
              {allLeads.map((l) => (
                <label
                  key={l.id}
                  className="flex items-center gap-3 px-4 py-3 hover:bg-gray-800/40 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selected.has(l.id)}
                    onChange={() => toggle(l.id)}
                    className="accent-indigo-500"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-gray-200">{l.first_name} {l.last_name}</p>
                    <p className="text-xs text-gray-500 truncate">{l.email} · {l.company}</p>
                  </div>
                  <StatusBadge status={l.status} />
                </label>
              ))}
            </div>

            {error && (
              <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>
            )}

            <button
              onClick={handleAttach}
              disabled={selected.size === 0 || loading}
              className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-50 transition-colors"
            >
              {loading ? 'Attaching…' : `Attach ${selected.size} Lead${selected.size !== 1 ? 's' : ''} & Create Drafts`}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

type CampaignLeadRow = {
  lead_id: string;
  status: string;
  lead: Lead;
};

export default function CampaignDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [campaignLeads, setCampaignLeads] = useState<CampaignLeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAddStep, setShowAddStep] = useState(false);
  const [showAttachLeads, setShowAttachLeads] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const [notes, setNotes] = useState('');
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSaved, setNotesSaved] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const notesSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sequenceQueue, setSequenceQueue] = useState<SequenceQueueDraft[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [c, cl, sq] = await Promise.all([
        campaignsApi.get(id),
        campaignsApi.getLeads(id),
        campaignsApi.sequenceQueue(id),
      ]);
      setCampaign(c);
      setCampaignLeads(cl as CampaignLeadRow[]);
      setNotes(c.notes ?? '');
      setSequenceQueue(sq);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load campaign');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function changeStatus(status: string) {
    if (!id) return;
    setStatusSaving(true);
    try {
      await campaignsApi.update(id, { status });
      await load();
    } catch {
      // ignore
    } finally {
      setStatusSaving(false);
    }
  }

  async function saveNotes() {
    if (!id) return;
    setNotesSaving(true);
    setNotesError(null);
    setNotesSaved(false);
    try {
      await campaignsApi.update(id, { notes: notes || null });
      setNotesSaved(true);
      setTimeout(() => setNotesSaved(false), 2500);
    } catch (e) {
      setNotesError(e instanceof Error ? e.message : 'שגיאה בשמירה');
    } finally {
      setNotesSaving(false);
    }
  }

  function handleNotesChange(val: string) {
    setNotes(val);
    setNotesSaved(false);
    if (notesSaveTimer.current) clearTimeout(notesSaveTimer.current);
    notesSaveTimer.current = setTimeout(() => saveNotes(), 1500);
  }

  if (loading) return <LoadingState label="Loading campaign…" />;
  if (error || !campaign) return <ErrorState message={error ?? 'Campaign not found'} onRetry={load} />;

  const attachedIds = new Set(campaignLeads.map((cl) => cl.lead_id));

  return (
    <>
      <div className="space-y-6 max-w-4xl">
        {/* Header */}
        <div className="flex items-start gap-4">
          <button
            onClick={() => navigate('/campaigns')}
            className="mt-1 text-gray-500 hover:text-gray-300 transition-colors"
          >
            <ArrowLeft size={18} />
          </button>
          <div className="flex-1">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-lg font-semibold text-white">{campaign.name}</h2>
              <CampaignStatusBadge status={campaign.status} />
            </div>
            <p className="text-sm text-gray-500 mt-1">
              Daily limit: {campaign.daily_limit} · Window: {campaign.send_window_start}–{campaign.send_window_end} {campaign.timezone}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={load} className="p-1.5 text-gray-500 hover:text-gray-300 hover:bg-gray-800 rounded-lg transition-colors">
              <RefreshCw size={14} />
            </button>
          </div>
        </div>

        {/* Status control */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-400">Campaign status:</span>
            {(['draft', 'active', 'paused', 'archived'] as const).map((s) => (
              <button
                key={s}
                onClick={() => changeStatus(s)}
                disabled={statusSaving || campaign.status === s}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                  campaign.status === s
                    ? 'bg-indigo-600 text-white'
                    : 'bg-gray-800 text-gray-400 hover:text-gray-200 disabled:opacity-40'
                }`}
              >
                {s}
              </button>
            ))}
            {statusSaving && <Spinner className="w-4 h-4 text-gray-400" />}
          </div>
          {campaign.status === 'active' && (
            <p className="text-xs text-emerald-400 mt-2">
              ✓ Active — approved drafts will be sent automatically by the scheduler
            </p>
          )}
          {campaign.status === 'draft' && (
            <p className="text-xs text-amber-400 mt-2">
              Set to <strong>active</strong> when ready to start sending
            </p>
          )}
        </div>

        {/* Campaign Notes */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-800">
            <div className="flex items-center gap-2">
              <StickyNote size={15} className="text-gray-500" />
              <span className="text-sm font-semibold text-gray-300">הערות קמפיין</span>
              <span className="text-xs text-gray-600 font-normal">— מועברות ל-AI בעת יצירת תגובות</span>
            </div>
            <div className="flex items-center gap-2">
              {notesSaving && <span className="text-xs text-gray-500">שומר…</span>}
              {notesSaved && (
                <span className="flex items-center gap-1 text-xs text-emerald-400">
                  <CheckCircle size={12} /> נשמר
                </span>
              )}
              {notesError && <span className="text-xs text-red-400">{notesError}</span>}
            </div>
          </div>
          <div className="px-5 py-4">
            <textarea
              value={notes}
              onChange={(e) => handleNotesChange(e.target.value)}
              rows={5}
              placeholder="הוסף הערות ספציפיות לקמפיין זה — לדוגמה: טון, נושאי שיחה, CTA מועדף, דגשים למענה על מיילים...&#10;&#10;ה-AI ישתמש בהערות אלו בעת יצירת תגובות לכל ליד בקמפיין."
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500 resize-none leading-relaxed"
            />
          </div>
        </div>

        {/* Steps */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-800">
            <div className="flex items-center gap-2">
              <Layers size={15} className="text-gray-500" />
              <span className="text-sm font-semibold text-gray-300">
                Email Steps
                <span className="ml-2 text-gray-600 font-normal">({campaign.steps.length})</span>
              </span>
            </div>
            <button
              onClick={() => setShowAddStep(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 text-sm transition-colors"
            >
              <Plus size={13} />
              Add Step
            </button>
          </div>

          {campaign.steps.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <p className="text-sm text-gray-500 mb-1">No steps yet</p>
              <p className="text-xs text-gray-600">Add at least one step before attaching leads.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-800/50">
              {campaign.steps.map((step) => (
                <div key={step.id} className="flex items-center gap-4 px-5 py-3">
                  <div className="w-7 h-7 rounded-full bg-indigo-600/20 text-indigo-400 flex items-center justify-center text-xs font-bold flex-shrink-0">
                    {step.step_number}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-200">
                      {(step as unknown as { template?: { name: string } }).template?.name ?? step.template_id}
                    </p>
                    <p className="text-xs text-gray-500">
                      {step.delay_days === 0 ? 'Send immediately' : `After ${step.delay_days} day${step.delay_days !== 1 ? 's' : ''}`}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Enrolled Leads */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-800">
            <div className="flex items-center gap-2">
              <Users size={15} className="text-gray-500" />
              <span className="text-sm font-semibold text-gray-300">
                Enrolled Leads
                <span className="ml-2 text-gray-600 font-normal">({campaignLeads.length})</span>
              </span>
            </div>
            <button
              onClick={() => setShowAttachLeads(true)}
              disabled={campaign.steps.length === 0}
              title={campaign.steps.length === 0 ? 'Add a step first' : ''}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus size={13} />
              Attach Leads
            </button>
          </div>

          {campaignLeads.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <p className="text-sm text-gray-500 mb-1">No leads enrolled yet</p>
              <p className="text-xs text-gray-600">
                Attaching leads will auto-create step-1 drafts for each one.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Lead</th>
                    <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Email</th>
                    <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Company</th>
                    <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Lead Status</th>
                    <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Temp</th>
                    <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Enrol Status</th>
                  </tr>
                </thead>
                <tbody>
                  {campaignLeads.map((cl) => (
                    <tr key={cl.lead_id} className="border-b border-gray-800/50 hover:bg-gray-800/30 transition-colors">
                      <td className="px-5 py-3 text-gray-200">
                        {cl.lead.first_name} {cl.lead.last_name}
                      </td>
                      <td className="px-5 py-3 text-gray-400 text-xs font-mono">{cl.lead.email}</td>
                      <td className="px-5 py-3 text-gray-400">{cl.lead.company}</td>
                      <td className="px-5 py-3"><StatusBadge status={cl.lead.status} /></td>
                      <td className="px-5 py-3"><TempBadge temp={cl.lead.lead_temperature} /></td>
                      <td className="px-5 py-3">
                        <span className={`text-xs font-medium ${
                          cl.status === 'active' ? 'text-emerald-400' :
                          cl.status === 'paused' ? 'text-amber-400' :
                          'text-gray-500'
                        }`}>{cl.status}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {/* Sequence Queue — step 2+ approved drafts waiting for the scheduler */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <button
            onClick={() => setQueueOpen((o) => !o)}
            className="w-full flex items-center justify-between px-5 py-4 hover:bg-gray-800/30 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Clock size={15} className="text-gray-500" />
              <span className="text-sm font-semibold text-gray-300">
                Sequence Queue
              </span>
              {sequenceQueue.length > 0 ? (
                <span className="ml-1 px-2 py-0.5 rounded-full text-xs font-medium bg-amber-500/20 text-amber-400">
                  {sequenceQueue.length}
                </span>
              ) : (
                <span className="text-gray-600 font-normal text-xs ml-1">(ריק)</span>
              )}
              <span className="text-xs text-gray-600 font-normal">— מיילי sequence ממתינים לשליחה אוטומטית</span>
            </div>
            {queueOpen ? (
              <ChevronUp size={15} className="text-gray-500" />
            ) : (
              <ChevronDown size={15} className="text-gray-500" />
            )}
          </button>

          {queueOpen && (
            <>
              {sequenceQueue.length === 0 ? (
                <div className="px-5 py-6 border-t border-gray-800 text-center">
                  <p className="text-sm text-gray-500">אין מיילים ממתינים בתור</p>
                  <p className="text-xs text-gray-600 mt-1">כל מיילי ה-Sequence נשלחו או שעדיין לא הגיע תורם</p>
                </div>
              ) : (
                <div className="border-t border-gray-800 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-800">
                        <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">ליד</th>
                        <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">אימייל</th>
                        <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">נושא</th>
                        <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Step</th>
                        <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">שליחה מתוכננת</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sequenceQueue.map((q) => (
                        <tr key={q.id} className="border-b border-gray-800/50 hover:bg-gray-800/20 transition-colors">
                          <td className="px-5 py-3 text-gray-200">
                            {q.lead.first_name} {q.lead.last_name ?? ''}
                          </td>
                          <td className="px-5 py-3 text-gray-400 text-xs font-mono">{q.lead.email}</td>
                          <td className="px-5 py-3 text-gray-400 truncate max-w-[200px]">{q.subject}</td>
                          <td className="px-5 py-3">
                            <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-indigo-600/20 text-indigo-400 text-xs font-bold">
                              {q.step_number}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-gray-400 text-xs whitespace-nowrap">
                            {q.scheduled_at
                              ? new Date(q.scheduled_at).toLocaleString(undefined, {
                                  month: 'short', day: 'numeric',
                                  hour: '2-digit', minute: '2-digit',
                                })
                              : 'בהקדם האפשרי'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {showAddStep && (
        <AddStepModal
          campaignId={campaign.id}
          existingStepCount={campaign.steps.length}
          onClose={() => setShowAddStep(false)}
          onDone={load}
        />
      )}

      {showAttachLeads && (
        <AttachLeadsModal
          campaignId={campaign.id}
          alreadyAttached={attachedIds}
          onClose={() => setShowAttachLeads(false)}
          onDone={load}
        />
      )}
    </>
  );
}
