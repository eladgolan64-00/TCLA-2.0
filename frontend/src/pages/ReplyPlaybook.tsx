import { useEffect, useState, useCallback, useRef } from 'react';
import { Plus, RefreshCw, CheckCircle, Archive, Trash2, Pencil, Eye, XCircle, ArrowRightCircle, Lock, BookOpen, ChevronUp, ChevronDown } from 'lucide-react';
import { playbook as playbookApi, type PlaybookCaseInput, type ConvertReviewItemInput } from '../lib/api';
import type { ReplyPlaybookCase, PlaybookStatus, ReplyPlaybookReviewItem, ReviewItemStatus } from '../lib/types';
import { LoadingState, ErrorState } from '../components/States';
import Modal, { Field, Input, Textarea, Select, SubmitButton } from '../components/Modal';

// ─── PIN gate ─────────────────────────────────────────────────────────────────

const PIN_SESSION_KEY = 'tcla_pin_session';
const PIN_STORAGE_KEY = 'tcla_settings_pin';
const DEFAULT_PIN = '1234';

function getStoredPin() {
  return localStorage.getItem(PIN_STORAGE_KEY) || DEFAULT_PIN;
}

function PinGate({ onUnlock }: { onUnlock: () => void }) {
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
    if (d && idx === 3) {
      const pin = [...next.slice(0, 3), d].join('');
      verify(pin);
    }
  }

  function handleKey(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      refs[idx - 1].current?.focus();
    }
    if (e.key === 'Enter') verify(digits.join(''));
  }

  function verify(pin: string) {
    if (pin.length < 4) return;
    if (pin === getStoredPin()) {
      sessionStorage.setItem(PIN_SESSION_KEY, '1');
      onUnlock();
    } else {
      setError('PIN שגוי. נסה שוב.');
      setDigits(['', '', '', '']);
      setTimeout(() => refs[0].current?.focus(), 50);
    }
  }

  return (
    <div className="max-w-sm mx-auto mt-20">
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
        <div className="w-12 h-12 rounded-xl bg-indigo-600/20 flex items-center justify-center mx-auto mb-4">
          <Lock size={22} className="text-indigo-400" />
        </div>
        <h2 className="text-base font-semibold text-white mb-1">Reply Playbook</h2>
        <p className="text-sm text-gray-500 mb-6">הכנס קוד PIN בן 4 ספרות</p>
        <div className="flex justify-center gap-3 mb-6">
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
              className="w-12 h-14 text-center text-xl font-bold bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
            />
          ))}
        </div>
        {error && <p className="text-sm text-red-400 mb-2">{error}</p>}
        <p className="text-xs text-gray-600">ברירת מחדל: 1234</p>
      </div>
    </div>
  );
}

// ─── Status badges ────────────────────────────────────────────────────────────

const STATUS_STYLES: Record<PlaybookStatus, string> = {
  draft: 'bg-gray-700 text-gray-300',
  approved: 'bg-green-600/20 text-green-400',
  archived: 'bg-gray-800 text-gray-500',
};

function StatusBadge({ status }: { status: PlaybookStatus }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${STATUS_STYLES[status]}`}>
      {status}
    </span>
  );
}

const REVIEW_STATUS_STYLES: Record<ReviewItemStatus, string> = {
  new:       'bg-amber-500/20 text-amber-400',
  in_review: 'bg-blue-500/20 text-blue-400',
  converted: 'bg-green-600/20 text-green-400',
  ignored:   'bg-gray-800 text-gray-500',
};

function ReviewStatusBadge({ status }: { status: ReviewItemStatus }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${REVIEW_STATUS_STYLES[status]}`}>
      {status.replace('_', ' ')}
    </span>
  );
}

// ─── Rule list editor ─────────────────────────────────────────────────────────

function RuleListEditor({
  label,
  hint,
  rules,
  onChange,
  placeholder,
}: {
  label: string;
  hint?: string;
  rules: string[];
  onChange: (rules: string[]) => void;
  placeholder?: string;
}) {
  function add() { onChange([...rules, '']); }
  function remove(i: number) { onChange(rules.filter((_, idx) => idx !== i)); }
  function update(i: number, val: string) {
    const next = [...rules];
    next[i] = val;
    onChange(next);
  }
  function move(i: number, dir: -1 | 1) {
    const next = [...rules];
    const j = i + dir;
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  }

  return (
    <div>
      <div className="flex items-baseline gap-2 mb-1.5">
        <label className="text-xs font-medium text-gray-400">{label}</label>
        {hint && <span className="text-xs text-gray-600">{hint}</span>}
      </div>
      <div className="space-y-1.5">
        {rules.map((rule, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <span className="text-gray-600 text-xs w-5 text-right shrink-0">{i + 1}.</span>
            <input
              value={rule}
              onChange={(e) => update(i, e.target.value)}
              placeholder={placeholder}
              className="flex-1 px-3 py-1.5 rounded-md bg-gray-800 border border-gray-700 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
            />
            <button
              type="button"
              onClick={() => move(i, -1)}
              disabled={i === 0}
              title="Move up"
              className="p-1 rounded text-gray-600 hover:text-gray-300 disabled:opacity-20 transition-colors"
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              onClick={() => move(i, 1)}
              disabled={i === rules.length - 1}
              title="Move down"
              className="p-1 rounded text-gray-600 hover:text-gray-300 disabled:opacity-20 transition-colors"
            >
              <ChevronDown size={13} />
            </button>
            <button
              type="button"
              onClick={() => remove(i)}
              title="Remove rule"
              className="p-1 rounded text-red-500/50 hover:text-red-400 transition-colors"
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={add}
          className="flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 transition-colors py-0.5 mt-0.5"
        >
          <Plus size={12} />
          Add rule
        </button>
      </div>
    </div>
  );
}

// ─── Case form (create / edit) ────────────────────────────────────────────────

const EMPTY_FORM: PlaybookCaseInput = {
  title: '',
  classification: '',
  scenario_summary: '',
  inbound_example: '',
  guidance: '',
  reply_example: '',
  tone: '',
  intent: '',
  must_include: [],
  must_avoid: [],
};

function CaseForm({
  initial,
  onSubmit,
  onClose,
  submitLabel,
  extraStatusField,
  onStatusChange,
  selectedStatus,
}: {
  initial?: ReplyPlaybookCase | Partial<PlaybookCaseInput>;
  onSubmit: (data: PlaybookCaseInput) => Promise<void>;
  onClose: () => void;
  submitLabel: string;
  extraStatusField?: boolean;
  onStatusChange?: (s: 'draft' | 'approved') => void;
  selectedStatus?: 'draft' | 'approved';
}) {
  const initialIsCase = initial && 'id' in initial;
  const [form, setForm] = useState<PlaybookCaseInput>(
    initial
      ? {
          title:            (initial as PlaybookCaseInput).title            ?? '',
          classification:   (initial as PlaybookCaseInput).classification   ?? '',
          scenario_summary: (initial as PlaybookCaseInput).scenario_summary ?? '',
          inbound_example:  (initial as PlaybookCaseInput).inbound_example  ?? '',
          guidance:         (initial as PlaybookCaseInput).guidance         ?? '',
          reply_example:    (initial as PlaybookCaseInput).reply_example    ?? '',
          tone:             (initial as PlaybookCaseInput).tone             ?? '',
          intent:           (initial as PlaybookCaseInput).intent           ?? '',
          must_include:     (initial as PlaybookCaseInput).must_include     ?? [],
          must_avoid:       (initial as PlaybookCaseInput).must_avoid       ?? [],
        }
      : EMPTY_FORM
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function set(field: Exclude<keyof PlaybookCaseInput, 'must_include' | 'must_avoid'>, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }
  function setRules(field: 'must_include' | 'must_avoid', rules: string[]) {
    setForm((prev) => ({ ...prev, [field]: rules }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const payload: PlaybookCaseInput = {
        ...form,
        inbound_example: form.inbound_example || undefined,
        reply_example:   form.reply_example   || undefined,
        tone:            form.tone            || undefined,
        intent:          form.intent          || undefined,
        must_include:    (form.must_include ?? []).map(r => r.trim()).filter(Boolean),
        must_avoid:      (form.must_avoid   ?? []).map(r => r.trim()).filter(Boolean),
      };
      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field label="Title" required>
        <Input
          value={form.title}
          onChange={(e) => set('title', e.target.value)}
          placeholder="e.g. Interested — wants pricing"
          required
        />
      </Field>

      {!initialIsCase && (
        <Field label="Classification" required hint="Matches the AI classification label for this scenario.">
          <Select
            value={form.classification}
            onChange={(e) => set('classification', e.target.value)}
            required
          >
            <option value="">— select classification —</option>
            <option value="interested">interested</option>
            <option value="clarifying">clarifying</option>
            <option value="not_interested">not_interested</option>
            <option value="soft_opportunity">soft_opportunity</option>
            <option value="meeting_intent">meeting_intent</option>
            <option value="rfp_requested">rfp_requested</option>
            <option value="out_of_office">out_of_office</option>
            <option value="bounce">bounce</option>
            <option value="unsubscribe">unsubscribe</option>
            <option value="unknown">unknown</option>
          </Select>
        </Field>
      )}

      {initialIsCase && (
        <Field label="Classification" hint="Set from original classification — read only.">
          <Input value={form.classification} readOnly className="opacity-60 cursor-not-allowed" />
        </Field>
      )}

      <Field label="Scenario Summary" required>
        <Textarea
          value={form.scenario_summary}
          onChange={(e) => set('scenario_summary', e.target.value)}
          placeholder="Describe the situation: what did the lead say, what stage are they at?"
          rows={3}
          required
        />
      </Field>

      <Field label="Inbound Example" hint="Optional: paste a real or representative inbound email.">
        <Textarea
          value={form.inbound_example}
          onChange={(e) => set('inbound_example', e.target.value)}
          placeholder="Hi, I'd love to learn more about your pricing…"
          rows={3}
        />
      </Field>

      <Field label="Guidance" required hint="How should the AI respond in this scenario?">
        <Textarea
          value={form.guidance}
          onChange={(e) => set('guidance', e.target.value)}
          placeholder="Acknowledge their interest, share pricing context, and propose a call."
          rows={4}
          required
        />
      </Field>

      <Field label="Reply Example" hint="Optional: paste an ideal reply for this scenario. The AI uses it as a style and structure reference — it will not copy it verbatim.">
        <Textarea
          value={form.reply_example ?? ''}
          onChange={(e) => set('reply_example', e.target.value)}
          placeholder={"Hi [Name],\n\nGreat to hear from you — happy to walk you through our pricing on a quick call…"}
          rows={5}
        />
      </Field>

      <div className="grid grid-cols-2 gap-4">
        <Field label="Tone">
          <Select value={form.tone} onChange={(e) => set('tone', e.target.value)}>
            <option value="">— select —</option>
            <option value="warm">Warm</option>
            <option value="professional">Professional</option>
            <option value="direct">Direct</option>
            <option value="soft">Soft</option>
            <option value="balanced">Balanced</option>
          </Select>
        </Field>

        <Field label="Intent">
          <Select value={form.intent} onChange={(e) => set('intent', e.target.value)}>
            <option value="">— select —</option>
            <option value="build_trust">Build Trust</option>
            <option value="answer">Answer</option>
            <option value="push_meeting">Push Meeting</option>
            <option value="close">Close</option>
          </Select>
        </Field>
      </div>

      <RuleListEditor
        label="Must Include"
        hint="Each rule is a concept or phrase the reply must contain. Evaluated independently."
        rules={form.must_include ?? []}
        onChange={(rules) => setRules('must_include', rules)}
        placeholder="e.g. mention reconnect timing"
      />

      <RuleListEditor
        label="Must Avoid"
        hint="Each rule is a concept or phrase the reply must not contain. Evaluated independently."
        rules={form.must_avoid ?? []}
        onChange={(rules) => setRules('must_avoid', rules)}
        placeholder="e.g. apologize or sound desperate"
      />

      {extraStatusField && onStatusChange && (
        <Field label="Save as">
          <Select
            value={selectedStatus ?? 'draft'}
            onChange={(e) => onStatusChange(e.target.value as 'draft' | 'approved')}
          >
            <option value="draft">Draft (review before use)</option>
            <option value="approved">Approved (active immediately)</option>
          </Select>
        </Field>
      )}

      {error && (
        <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <SubmitButton loading={loading}>{submitLabel}</SubmitButton>
    </form>
  );
}

// ─── Cases tab ────────────────────────────────────────────────────────────────

const CLASSIFICATIONS = [
  'interested', 'clarifying', 'not_interested', 'soft_opportunity',
  'meeting_intent', 'rfp_requested', 'out_of_office', 'bounce', 'unsubscribe', 'unknown',
];

function CasesTab() {
  const [list, setList] = useState<ReplyPlaybookCase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<ReplyPlaybookCase | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [classificationFilter, setClassificationFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: { status?: string; classification?: string } = {};
      if (statusFilter) params.status = statusFilter;
      if (classificationFilter) params.classification = classificationFilter;
      setList(await playbookApi.list(Object.keys(params).length ? params : undefined));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load playbook cases');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, classificationFilter]);

  useEffect(() => { load(); }, [load]);

  async function handleCreate(data: PlaybookCaseInput) {
    await playbookApi.create(data);
    await load();
  }

  async function handleUpdate(data: PlaybookCaseInput) {
    if (!editing) return;
    await playbookApi.update(editing.id, data);
    await load();
  }

  async function handleApprove(id: string) {
    await playbookApi.approve(id);
    await load();
  }

  async function handleArchive(id: string) {
    await playbookApi.archive(id);
    await load();
  }

  async function handleDelete(id: string) {
    if (!window.confirm('Delete this playbook case? This cannot be undone.')) return;
    await playbookApi.delete(id);
    await load();
  }

  return (
    <>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
          >
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="approved">Approved</option>
            <option value="archived">Archived</option>
          </select>

          <select
            value={classificationFilter}
            onChange={(e) => setClassificationFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
          >
            <option value="">All classifications</option>
            {CLASSIFICATIONS.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <p className="text-sm text-gray-500">
            {list.length} case{list.length !== 1 ? 's' : ''}
          </p>

          <div className="flex items-center gap-2 ml-auto">
            <button
              onClick={load}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
            >
              <RefreshCw size={14} />
            </button>
            <button
              onClick={() => setShowCreate(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
            >
              <Plus size={15} />
              New Case
            </button>
          </div>
        </div>

        {loading ? (
          <LoadingState label="Loading playbook cases…" />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : list.length === 0 ? (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-10 text-center">
            <p className="text-gray-500 mb-1">No playbook cases yet</p>
            <p className="text-sm text-gray-600 mb-4">
              Create cases to define how the AI should respond to different inbound scenarios.
            </p>
            <button
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
            >
              <Plus size={15} />
              Create your first case
            </button>
          </div>
        ) : (
          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="grid grid-cols-[1fr_160px_100px_120px_280px] gap-4 px-5 py-3 border-b border-gray-800 text-xs font-medium text-gray-500 uppercase tracking-wide">
              <span>Title</span>
              <span>Classification</span>
              <span>Status</span>
              <span>Created</span>
              <span className="text-right">Actions</span>
            </div>

            {list.map((c) => (
              <div
                key={c.id}
                className="grid grid-cols-[1fr_160px_100px_120px_280px] gap-4 px-5 py-4 border-b border-gray-800/50 last:border-0 hover:bg-gray-800/20 transition-colors items-center"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-200 truncate">{c.title}</p>
                  <p className="text-xs text-gray-500 truncate mt-0.5">{c.scenario_summary}</p>
                </div>

                <span className="text-xs text-gray-400 font-mono truncate">{c.classification}</span>

                <StatusBadge status={c.status} />

                <span className="text-xs text-gray-600">
                  {new Date(c.created_at).toLocaleDateString()}
                </span>

                <div className="flex items-center justify-end gap-1.5">
                  <button
                    onClick={() => setEditing(c)}
                    title="Edit"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-gray-400 hover:text-gray-100 bg-gray-800 hover:bg-gray-700 transition-colors"
                  >
                    <Pencil size={13} />
                    <span>Edit</span>
                  </button>

                  {c.status === 'draft' && (
                    <button
                      onClick={() => handleApprove(c.id)}
                      title="Approve"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-green-400 hover:text-green-200 bg-green-500/10 hover:bg-green-500/20 transition-colors"
                    >
                      <CheckCircle size={13} />
                      <span>Approve</span>
                    </button>
                  )}

                  {(c.status === 'draft' || c.status === 'approved') && (
                    <button
                      onClick={() => handleArchive(c.id)}
                      title="Archive"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-amber-400 hover:text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 transition-colors"
                    >
                      <Archive size={13} />
                      <span>Archive</span>
                    </button>
                  )}

                  <button
                    onClick={() => handleDelete(c.id)}
                    title="Delete"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-red-400 hover:text-red-200 bg-red-500/10 hover:bg-red-500/20 transition-colors"
                  >
                    <Trash2 size={13} />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showCreate && (
        <Modal title="New Playbook Case" onClose={() => setShowCreate(false)} width="lg">
          <CaseForm
            onSubmit={handleCreate}
            onClose={() => setShowCreate(false)}
            submitLabel="Create Case"
          />
        </Modal>
      )}

      {editing && (
        <Modal title={`Edit: ${editing.title}`} onClose={() => setEditing(null)} width="lg">
          <CaseForm
            initial={editing}
            onSubmit={handleUpdate}
            onClose={() => setEditing(null)}
            submitLabel="Save Changes"
          />
        </Modal>
      )}
    </>
  );
}

// ─── Needs Playbook tab ───────────────────────────────────────────────────────

function NeedsPlaybookTab() {
  const [items, setItems] = useState<ReplyPlaybookReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('new');
  const [converting, setConverting] = useState<ReplyPlaybookReviewItem | null>(null);
  const [convertStatus, setConvertStatus] = useState<'draft' | 'approved'>('draft');
  const [previewItem, setPreviewItem] = useState<ReplyPlaybookReviewItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await playbookApi.listReviewItems(statusFilter ? { status: statusFilter } : undefined));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load review items');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => { load(); }, [load]);

  async function handleMarkInReview(id: string) {
    try {
      await playbookApi.markReviewItemInReview(id);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Failed');
    }
  }

  async function handleIgnore(id: string) {
    if (!window.confirm('Ignore this review item?')) return;
    try {
      await playbookApi.ignoreReviewItem(id);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Failed');
    }
  }

  async function handleConvert(data: PlaybookCaseInput) {
    if (!converting) return;
    const payload: ConvertReviewItemInput = {
      ...data,
      status: convertStatus,
    };
    await playbookApi.convertReviewItem(converting.id, payload);
    await load();
  }

  const scoreColor = (score: number | null) => {
    if (score === null) return 'text-gray-600';
    if (score >= 0.3) return 'text-green-400';
    if (score >= 0.1) return 'text-amber-400';
    return 'text-red-400';
  };

  return (
    <>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
          >
            <option value="">All statuses</option>
            <option value="new">New</option>
            <option value="in_review">In Review</option>
            <option value="converted">Converted</option>
            <option value="ignored">Ignored</option>
          </select>

          <p className="text-sm text-gray-500">
            {items.length} item{items.length !== 1 ? 's' : ''}
          </p>

          <button
            onClick={load}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors ml-auto"
          >
            <RefreshCw size={14} />
          </button>
        </div>

        {loading ? (
          <LoadingState label="Loading review items…" />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : items.length === 0 ? (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-10 text-center">
            <p className="text-gray-500 mb-1">No items in this queue</p>
            <p className="text-sm text-gray-600">
              Unmatched inbound emails will appear here for review.
            </p>
          </div>
        ) : (
          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="grid grid-cols-[120px_1fr_110px_80px_140px_200px] gap-4 px-5 py-3 border-b border-gray-800 text-xs font-medium text-gray-500 uppercase tracking-wide">
              <span>Date</span>
              <span>Classification</span>
              <span>Interest</span>
              <span>Score</span>
              <span>Status</span>
              <span className="text-right">Actions</span>
            </div>

            {items.map((item) => (
              <div
                key={item.id}
                className="grid grid-cols-[120px_1fr_110px_80px_140px_200px] gap-4 px-5 py-4 border-b border-gray-800/50 last:border-0 hover:bg-gray-800/20 transition-colors items-center"
              >
                <span className="text-xs text-gray-500">
                  {new Date(item.created_at).toLocaleDateString()}
                </span>

                <span className="text-xs text-gray-300 font-mono truncate">
                  {item.classification ?? '—'}
                </span>

                <span className="text-xs text-gray-400 truncate">
                  {item.interest_level ?? '—'}
                </span>

                <span className={`text-xs font-mono font-semibold ${scoreColor(item.match_score)}`}>
                  {item.match_score !== null ? item.match_score.toFixed(2) : '—'}
                </span>

                <ReviewStatusBadge status={item.status} />

                <div className="flex items-center justify-end gap-1.5">
                  <button
                    onClick={() => setPreviewItem(item)}
                    title="Preview body"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-gray-400 hover:text-gray-100 bg-gray-800 hover:bg-gray-700 transition-colors"
                  >
                    <Eye size={13} />
                    <span>Preview</span>
                  </button>

                  {item.status === 'new' && (
                    <button
                      onClick={() => handleMarkInReview(item.id)}
                      title="Mark in review"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-blue-400 hover:text-blue-200 bg-blue-500/10 hover:bg-blue-500/20 transition-colors"
                    >
                      <BookOpen size={13} />
                      <span>Review</span>
                    </button>
                  )}

                  {(item.status === 'new' || item.status === 'in_review') && (
                    <>
                      <button
                        onClick={() => { setConverting(item); setConvertStatus('draft'); }}
                        title="Convert to case"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-green-400 hover:text-green-200 bg-green-500/10 hover:bg-green-500/20 transition-colors"
                      >
                        <ArrowRightCircle size={13} />
                        <span>Convert</span>
                      </button>
                      <button
                        onClick={() => handleIgnore(item.id)}
                        title="Ignore"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-red-400 hover:text-red-200 bg-red-500/10 hover:bg-red-500/20 transition-colors"
                      >
                        <XCircle size={13} />
                        <span>Ignore</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {previewItem && (
        <Modal title="Inbound Email Body" onClose={() => setPreviewItem(null)} width="lg">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <p className="text-xs text-gray-500 mb-1">Classification</p>
                <p className="text-gray-300 font-mono">{previewItem.classification ?? '—'}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Interest Level</p>
                <p className="text-gray-300">{previewItem.interest_level ?? '—'}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Match Score</p>
                <p className={`font-mono ${scoreColor(previewItem.match_score)}`}>
                  {previewItem.match_score !== null ? previewItem.match_score.toFixed(3) : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Match Reason</p>
                <p className="text-gray-400 text-xs">{previewItem.match_reason ?? '—'}</p>
              </div>
            </div>
            <div>
              <p className="text-xs text-gray-500 mb-1">Body Text</p>
              <pre className="text-xs text-gray-300 bg-gray-800 rounded-lg p-3 whitespace-pre-wrap max-h-64 overflow-y-auto">
                {previewItem.body_text ?? '(no body)'}
              </pre>
            </div>
          </div>
        </Modal>
      )}

      {converting && (
        <Modal
          title="Convert to Playbook Case"
          onClose={() => setConverting(null)}
          width="lg"
        >
          <p className="text-xs text-gray-500 mb-4">
            Classification: <span className="text-gray-300 font-mono">{converting.classification ?? '—'}</span>
            {' · '}Interest: <span className="text-gray-300">{converting.interest_level ?? '—'}</span>
          </p>
          <CaseForm
            initial={{
              title: '',
              classification: converting.classification ?? '',
              scenario_summary: '',
              inbound_example: converting.body_text ?? '',
              guidance: '',
            }}
            onSubmit={handleConvert}
            onClose={() => setConverting(null)}
            submitLabel="Convert to Case"
            extraStatusField
            onStatusChange={setConvertStatus}
            selectedStatus={convertStatus}
          />
        </Modal>
      )}
    </>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

type Tab = 'cases' | 'needs_playbook';

function ReplyPlaybookContent() {
  const [tab, setTab] = useState<Tab>('cases');

  return (
    <div className="space-y-4">
      {/* Tab bar */}
      <div className="flex items-center gap-1 border-b border-gray-800 pb-0">
        {(['cases', 'needs_playbook'] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${
              tab === t
                ? 'text-indigo-400 border-b-2 border-indigo-500 -mb-px bg-transparent'
                : 'text-gray-500 hover:text-gray-300'
            }`}
          >
            {t === 'cases' ? 'Cases' : 'Needs Playbook'}
          </button>
        ))}
      </div>

      {tab === 'cases' ? <CasesTab /> : <NeedsPlaybookTab />}
    </div>
  );
}

export default function ReplyPlaybook() {
  const [pinUnlocked, setPinUnlocked] = useState(
    () => sessionStorage.getItem(PIN_SESSION_KEY) === '1'
  );

  if (!pinUnlocked) {
    return <PinGate onUnlock={() => setPinUnlocked(true)} />;
  }

  return <ReplyPlaybookContent />;
}
