import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, CheckCircle, XCircle, Cpu, FileText, ChevronDown, ChevronUp } from 'lucide-react';
import { replies as repliesApi, dashboard } from '../lib/api';
import type { EmailEvent, ReviewQueue as ReviewQueueType } from '../lib/types';
import { Badge } from '../components/Badge';
import { LoadingState, ErrorState, EmptyState, Spinner } from '../components/States';

function fmt(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const CLASSIFICATIONS = [
  'interested',
  'clarifying',
  'soft_opportunity',
  'meeting_intent',
  'rfp_requested',
  'not_interested',
  'out_of_office',
  'bounce',
  'unsubscribe',
  'unknown',
];

function EventRow({
  ev,
  onApprove,
  onReject,
  isActing,
  actingAction,
}: {
  ev: EmailEvent;
  onApprove: (overrideClassification?: string) => void;
  onReject: () => void;
  isActing: boolean;
  actingAction?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [localClass, setLocalClass] = useState(ev.ai_classification ?? '');

  const classChanged = localClass !== (ev.ai_classification ?? '');

  return (
    <>
      <tr
        className="border-b border-gray-800/50 hover:bg-gray-800/30 transition-colors cursor-pointer"
        onClick={() => setExpanded((v) => !v)}
      >
        <td className="px-4 py-3">
          <div className="flex items-center gap-1.5">
            {expanded ? <ChevronUp size={13} className="text-gray-500 flex-shrink-0" /> : <ChevronDown size={13} className="text-gray-500 flex-shrink-0" />}
            <p className="text-gray-200 truncate max-w-[160px]">{ev.subject ?? '(no subject)'}</p>
          </div>
        </td>
        <td className="px-4 py-3 text-gray-400 text-xs font-mono">{ev.from_email ?? '—'}</td>

        {/* Editable classification */}
        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
          <select
            value={localClass}
            onChange={(e) => setLocalClass(e.target.value)}
            className={`px-2 py-1 rounded text-xs border focus:outline-none focus:border-indigo-500 bg-gray-950 transition-colors ${
              classChanged
                ? 'border-amber-500/60 text-amber-300'
                : 'border-gray-700 text-gray-300'
            }`}
          >
            {localClass === '' && <option value="">—</option>}
            {CLASSIFICATIONS.map((c) => (
              <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>
            ))}
          </select>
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
          <p className="text-gray-400 text-xs truncate max-w-[180px]">
            {ev.classification_reason ?? '—'}
          </p>
        </td>
        <td className="px-4 py-3 text-gray-500 text-xs whitespace-nowrap">
          {fmt(ev.created_at)}
        </td>
        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-1">
            <button
              onClick={() => onApprove(classChanged ? localClass : undefined)}
              disabled={isActing}
              title={classChanged ? `Approve as "${localClass.replace(/_/g, ' ')}"` : 'Approve classification'}
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs disabled:opacity-40 transition-colors ${
                classChanged
                  ? 'bg-amber-600/20 text-amber-400 hover:bg-amber-600/30'
                  : 'bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30'
              }`}
            >
              {isActing && actingAction === 'approve'
                ? <Spinner className="w-3 h-3" />
                : <CheckCircle size={12} />}
              {classChanged ? 'Apply & Approve' : 'Approve'}
            </button>
            <button
              onClick={onReject}
              disabled={isActing}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-red-600/10 text-red-400 hover:bg-red-600/20 disabled:opacity-40 transition-colors"
            >
              {isActing && actingAction === 'reject'
                ? <Spinner className="w-3 h-3" />
                : <XCircle size={12} />}
              Reject
            </button>
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-gray-800/50 bg-gray-950/60">
          <td colSpan={7} className="px-6 py-4">
            <div className="space-y-3">
              {ev.classification_reason && (
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">AI Reason</p>
                  <p className="text-sm text-amber-300/80 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
                    {ev.classification_reason}
                  </p>
                </div>
              )}
              {ev.body_text ? (
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Email Body</p>
                  <pre className="text-sm text-gray-300 bg-gray-900 border border-gray-800 rounded-lg px-3 py-3 whitespace-pre-wrap font-sans leading-relaxed max-h-60 overflow-y-auto">
                    {ev.body_text}
                  </pre>
                </div>
              ) : (
                <p className="text-xs text-gray-600 italic">No email body available</p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export default function ReviewQueue() {
  const [events, setEvents] = useState<EmailEvent[]>([]);
  const [queueStats, setQueueStats] = useState<ReviewQueueType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<Record<string, 'approve' | 'reject'>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [bulkLoading, setBulkLoading] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      const [evs, stats] = await Promise.all([
        repliesApi.pendingReview({ limit: '100' }),
        dashboard.review(),
      ]);
      setEvents(evs);
      setQueueStats(stats);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load review queue');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function classify(eventId: string, action: 'approve' | 'reject', overrideClassification?: string) {
    setActing((prev) => ({ ...prev, [eventId]: action }));
    setActionError(null);
    try {
      if (action === 'approve') {
        if (overrideClassification) {
          await repliesApi.reclassify(eventId, overrideClassification);
        }
        await repliesApi.approveClassification(eventId);
        try { await repliesApi.generateDraft(eventId); } catch { /* non-fatal */ }
      } else {
        await repliesApi.rejectClassification(eventId);
      }
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : `Failed to ${action}`);
    } finally {
      setActing((prev) => { const n = { ...prev }; delete n[eventId]; return n; });
    }
  }

  async function runBulk(action: 'classify' | 'generate') {
    setBulkLoading(action);
    setActionError(null);
    try {
      if (action === 'classify') await repliesApi.classifyPending();
      else await repliesApi.generateDrafts();
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Bulk action failed');
    } finally {
      setBulkLoading(null);
    }
  }

  if (loading) return <LoadingState label="Loading review queue…" />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      {/* Stats strip */}
      {queueStats && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            { label: 'Needs Classification Review', value: queueStats.pending_classification_review, color: 'text-amber-400' },
            { label: 'Pending Reply Drafts', value: queueStats.pending_reply_drafts, color: 'text-indigo-400' },
            { label: 'Failed Classifications', value: queueStats.failed_classifications, color: 'text-red-400' },
            { label: 'Failed Drafts', value: queueStats.failed_drafts, color: 'text-red-400' },
            { label: 'Unmatched Events', value: queueStats.unmatched_inbox_events, color: 'text-gray-400' },
          ].map(({ label, value, color }) => (
            <div key={label} className="bg-gray-900 border border-gray-800 rounded-xl p-4">
              <p className="text-xs text-gray-500">{label}</p>
              <p className={`text-xl font-bold mt-1 ${value > 0 ? color : 'text-gray-700'}`}>{value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Bulk actions */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => runBulk('classify')}
          disabled={!!bulkLoading}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 text-sm font-medium disabled:opacity-40 transition-colors"
        >
          {bulkLoading === 'classify' ? <Spinner className="w-4 h-4" /> : <Cpu size={15} />}
          Classify Pending
        </button>
        <button
          onClick={() => runBulk('generate')}
          disabled={!!bulkLoading}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 text-sm font-medium disabled:opacity-40 transition-colors"
        >
          {bulkLoading === 'generate' ? <Spinner className="w-4 h-4" /> : <FileText size={15} />}
          Generate Reply Drafts
        </button>
        <button
          onClick={load}
          className="ml-auto flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {actionError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-sm text-red-400">
          {actionError}
        </div>
      )}

      {/* Pending review table */}
      <div>
        <h2 className="text-sm font-semibold text-gray-300 mb-3">
          Pending Classification Review
          <span className="ml-2 text-gray-600 font-normal">({events.length})</span>
          <span className="ml-2 text-xs text-gray-600 font-normal">— לחץ על שורה לצפייה, שנה classification לפני אישור</span>
        </h2>

        {events.length === 0 ? (
          <EmptyState label="No events pending review — queue is clear" />
        ) : (
          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Subject</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">From</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Classification</th>
                    <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Confidence</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Reason</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Date</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <EventRow
                      key={ev.id}
                      ev={ev}
                      isActing={!!acting[ev.id]}
                      actingAction={acting[ev.id]}
                      onApprove={(override) => classify(ev.id, 'approve', override)}
                      onReject={() => classify(ev.id, 'reject')}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Classification status info */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
        <h3 className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Classification Status Key</h3>
        <div className="flex flex-wrap gap-2">
          <Badge variant="amber">needs_review — AI confidence &lt; 85% or terminal lead</Badge>
          <Badge variant="green">classified — auto-applied above 85% confidence</Badge>
          <Badge variant="red">failed — classification error</Badge>
        </div>
        <p className="text-xs text-gray-600 mt-2">
          שנה את ה-classification בשורה → לחץ "Apply &amp; Approve" כדי לאשר עם הסיווג החדש
        </p>
      </div>
    </div>
  );
}
