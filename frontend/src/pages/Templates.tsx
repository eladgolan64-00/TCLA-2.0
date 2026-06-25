import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { Plus, RefreshCw, ChevronDown, ChevronUp, Search, Pencil } from 'lucide-react';
import { templates as templatesApi } from '../lib/api';
import type { Template } from '../lib/types';
import { LoadingState, ErrorState } from '../components/States';
import Modal, { Field, Input, Textarea, SubmitButton } from '../components/Modal';
import EmailPreview from '../components/EmailPreview';

const LEAD_VARIABLES: { key: string; label: string }[] = [
  { key: 'first_name',  label: 'First Name' },
  { key: 'last_name',   label: 'Last Name' },
  { key: 'company',     label: 'Company' },
  { key: 'role',        label: 'Role / Title' },
  { key: 'email',       label: 'Email' },
  { key: 'status',      label: 'Lead Status' },
];

// ─── Template Row ─────────────────────────────────────────────────────────────

function TemplateRow({ t, onEdit }: { t: Template; onEdit: (t: Template) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [bodyView, setBodyView] = useState<'text' | 'preview'>('text');
  return (
    <div className="border-b border-gray-800/50 last:border-0">
      <div
        className="flex items-center gap-4 px-5 py-4 hover:bg-gray-800/30 cursor-pointer transition-colors"
        onClick={() => setExpanded((v) => !v)}
      >
        <div className="flex-1 min-w-0">
          <p className="font-medium text-gray-200">{t.name}</p>
          <p className="text-sm text-gray-500 truncate mt-0.5">{t.subject}</p>
        </div>
        {t.variables.length > 0 && (
          <div className="flex flex-wrap gap-1 shrink-0">
            {t.variables.map((v) => (
              <span key={v} className="px-1.5 py-0.5 rounded text-xs bg-indigo-600/20 text-indigo-400 font-mono">
                {'{' + v + '}'}
              </span>
            ))}
          </div>
        )}
        <span className="text-xs text-gray-600 shrink-0">
          {new Date(t.created_at).toLocaleDateString()}
        </span>
        <button
          onClick={(e) => { e.stopPropagation(); onEdit(t); }}
          className="p-1.5 rounded-lg text-gray-600 hover:text-gray-300 hover:bg-gray-700 transition-colors shrink-0"
          title="ערוך תבנית"
        >
          <Pencil size={13} />
        </button>
        {expanded ? (
          <ChevronUp size={14} className="text-gray-600 shrink-0" />
        ) : (
          <ChevronDown size={14} className="text-gray-600 shrink-0" />
        )}
      </div>
      {expanded && (
        <div className="px-5 pb-4">
          <div className="flex justify-end mb-2">
            <div className="flex gap-1 bg-gray-800 rounded-lg p-0.5">
              <button
                onClick={(e) => { e.stopPropagation(); setBodyView('text'); }}
                className={`px-2.5 py-1 rounded-md text-xs transition-colors ${bodyView === 'text' ? 'bg-gray-700 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`}
              >
                Text
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setBodyView('preview'); }}
                className={`px-2.5 py-1 rounded-md text-xs transition-colors ${bodyView === 'preview' ? 'bg-gray-700 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`}
              >
                Preview
              </button>
            </div>
          </div>
          {bodyView === 'preview' ? (
            <EmailPreview body={t.body} className="border border-gray-700 rounded-lg" />
          ) : (
            <pre className="bg-gray-800 rounded-lg p-4 text-xs text-gray-300 whitespace-pre-wrap overflow-x-auto leading-relaxed">
              {t.body}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Shared Template Form ─────────────────────────────────────────────────────

function TemplateForm({
  initial,
  onSubmit,
  onClose,
  submitLabel,
}: {
  initial?: Template;
  onSubmit: (data: { name: string; subject: string; body: string }) => Promise<void>;
  onClose: () => void;
  submitLabel: string;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [subject, setSubject] = useState(initial?.subject ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const lastFocusedField = useRef<'subject' | 'body'>('body');

  function insertVariable(varKey: string) {
    const token = `{${varKey}}`;
    if (lastFocusedField.current === 'subject' && subjectRef.current) {
      const el = subjectRef.current;
      const start = el.selectionStart ?? subject.length;
      const end = el.selectionEnd ?? subject.length;
      const next = subject.slice(0, start) + token + subject.slice(end);
      setSubject(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    } else if (bodyRef.current) {
      const el = bodyRef.current;
      const start = el.selectionStart ?? body.length;
      const end = el.selectionEnd ?? body.length;
      const next = body.slice(0, start) + token + body.slice(end);
      setBody(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await onSubmit({ name, subject, body });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field label="Template Name" required>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Cold Outreach - SaaS"
          required
        />
      </Field>

      <div>
        <p className="text-xs text-gray-500 mb-1.5">Insert lead field — click to add at cursor position:</p>
        <div className="flex flex-wrap gap-1.5">
          {LEAD_VARIABLES.map(({ key }) => (
            <button
              key={key}
              type="button"
              onClick={() => insertVariable(key)}
              className="px-2 py-0.5 rounded text-xs bg-indigo-600/20 text-indigo-400 font-mono hover:bg-indigo-600/40 hover:text-indigo-300 transition-colors border border-indigo-600/30"
              title={`Insert {${key}}`}
            >
              {'{' + key + '}'}
            </button>
          ))}
        </div>
      </div>

      <Field label="Subject Line" required>
        <Input
          ref={subjectRef}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          onFocus={() => { lastFocusedField.current = 'subject'; }}
          placeholder="e.g. Quick question for {first_name} at {company}"
          required
        />
      </Field>
      <Field
        label="Email Body"
        required
        hint="Variables are replaced automatically when sending to each lead."
      >
        <Textarea
          ref={bodyRef}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onFocus={() => { lastFocusedField.current = 'body'; }}
          placeholder={`Hi {first_name},\n\nI noticed {company} is growing fast...\n\nBest,\n[Your Name]`}
          rows={10}
          required
        />
      </Field>

      {error && (
        <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <SubmitButton loading={loading}>{submitLabel}</SubmitButton>
    </form>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function Templates() {
  const [list, setList] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<Template | null>(null);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setList(await templatesApi.list());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load templates');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    if (!q) return list;
    return list.filter((t) =>
      t.name.toLowerCase().includes(q) ||
      t.subject.toLowerCase().includes(q) ||
      t.body.toLowerCase().includes(q)
    );
  }, [list, search]);

  async function handleCreate(data: { name: string; subject: string; body: string }) {
    await templatesApi.create(data);
    await load();
  }

  async function handleEdit(data: { name: string; subject: string; body: string }) {
    if (!editingTemplate) return;
    await templatesApi.update(editingTemplate.id, data);
    await load();
  }

  return (
    <>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          {/* Search */}
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
            <input
              type="text"
              placeholder="חפש לפי שם, נושא, תוכן…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <p className="text-sm text-gray-500">
            {filtered.length}{search ? ` / ${list.length}` : ''} template{list.length !== 1 ? 's' : ''}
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
              New Template
            </button>
          </div>
        </div>

        {loading ? (
          <LoadingState label="Loading templates…" />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : list.length === 0 ? (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-10 text-center">
            <p className="text-gray-500 mb-1">No templates yet</p>
            <p className="text-sm text-gray-600 mb-4">
              Templates define the email subject and body for each campaign step.
            </p>
            <button
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
            >
              <Plus size={15} />
              Create your first template
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
            <p className="text-gray-500">אין תוצאות לחיפוש &ldquo;{search}&rdquo;</p>
          </div>
        ) : (
          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            {filtered.map((t) => (
              <TemplateRow key={t.id} t={t} onEdit={setEditingTemplate} />
            ))}
          </div>
        )}
      </div>

      {showCreate && (
        <Modal title="New Template" onClose={() => setShowCreate(false)}>
          <TemplateForm
            onSubmit={handleCreate}
            onClose={() => setShowCreate(false)}
            submitLabel="Create Template"
          />
        </Modal>
      )}

      {editingTemplate && (
        <Modal title={`ערוך: ${editingTemplate.name}`} onClose={() => setEditingTemplate(null)}>
          <TemplateForm
            initial={editingTemplate}
            onSubmit={handleEdit}
            onClose={() => setEditingTemplate(null)}
            submitLabel="שמור שינויים"
          />
        </Modal>
      )}
    </>
  );
}
