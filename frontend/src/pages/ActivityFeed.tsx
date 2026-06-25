import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Send, Reply, Brain, FileText, AlertTriangle, User } from 'lucide-react';
import { dashboard } from '../lib/api';
import type { ActivityItem, ActivityType } from '../lib/types';
import { LoadingState, ErrorState, EmptyState } from '../components/States';

function fmt(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const TYPE_CONFIG: Record<
  ActivityType,
  { icon: React.ReactNode; color: string; bg: string }
> = {
  email_sent: {
    icon: <Send size={14} />,
    color: 'text-indigo-400',
    bg: 'bg-indigo-600/20',
  },
  reply_received: {
    icon: <Reply size={14} />,
    color: 'text-emerald-400',
    bg: 'bg-emerald-600/20',
  },
  classified: {
    icon: <Brain size={14} />,
    color: 'text-blue-400',
    bg: 'bg-blue-600/20',
  },
  draft_created: {
    icon: <FileText size={14} />,
    color: 'text-gray-300',
    bg: 'bg-gray-700/40',
  },
  draft_failed: {
    icon: <AlertTriangle size={14} />,
    color: 'text-red-400',
    bg: 'bg-red-600/20',
  },
  lead_updated: {
    icon: <User size={14} />,
    color: 'text-amber-400',
    bg: 'bg-amber-600/20',
  },
};

const LIMIT_OPTIONS = [25, 50, 100, 200];

export default function ActivityFeed() {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await dashboard.activity(limit));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load activity');
    } finally {
      setLoading(false);
    }
  }, [limit]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <select
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          className="px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-gray-300 focus:outline-none focus:border-indigo-500"
        >
          {LIMIT_OPTIONS.map((l) => (
            <option key={l} value={l}>Last {l} items</option>
          ))}
        </select>
        <p className="text-sm text-gray-500">{items.length} events</p>
        <button
          onClick={load}
          className="ml-auto flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {loading ? (
        <LoadingState label="Loading activity…" />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : items.length === 0 ? (
        <EmptyState label="No activity recorded yet" />
      ) : (
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden divide-y divide-gray-800/50">
          {items.map((item, i) => {
            const cfg = TYPE_CONFIG[item.type] ?? TYPE_CONFIG.draft_created;
            return (
              <div key={i} className="flex items-start gap-4 px-5 py-4 hover:bg-gray-800/30 transition-colors">
                <div className={`mt-0.5 w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 ${cfg.bg} ${cfg.color}`}>
                  {cfg.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-medium ${cfg.color}`}>{item.title}</p>
                  {item.description && (
                    <p className="text-xs text-gray-500 mt-0.5 truncate">{item.description}</p>
                  )}
                  <div className="flex items-center gap-3 mt-1">
                    {item.lead_id && (
                      <span className="text-xs text-gray-600 font-mono">lead:{item.lead_id.slice(-8)}</span>
                    )}
                    {item.campaign_id && (
                      <span className="text-xs text-gray-600 font-mono">camp:{item.campaign_id.slice(-8)}</span>
                    )}
                  </div>
                </div>
                <span className="text-xs text-gray-600 whitespace-nowrap flex-shrink-0 mt-0.5">
                  {fmt(item.created_at)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
