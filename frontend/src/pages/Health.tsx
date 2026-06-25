import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, CheckCircle, XCircle, Clock, Play } from 'lucide-react';
import { health as healthApi, scheduler, inbox } from '../lib/api';
import type { HealthResponse } from '../lib/types';
import { Spinner } from '../components/States';

function StatusRow({
  label,
  status,
  detail,
}: {
  label: string;
  status: 'ok' | 'error' | 'unknown';
  detail?: string;
}) {
  return (
    <div className="flex items-center justify-between py-3 border-b border-gray-800 last:border-0">
      <div>
        <p className="text-sm font-medium text-gray-200">{label}</p>
        {detail && <p className="text-xs text-gray-500 mt-0.5">{detail}</p>}
      </div>
      <div className="flex items-center gap-2">
        {status === 'ok' && (
          <>
            <CheckCircle size={16} className="text-emerald-400" />
            <span className="text-sm text-emerald-400 font-medium">OK</span>
          </>
        )}
        {status === 'error' && (
          <>
            <XCircle size={16} className="text-red-400" />
            <span className="text-sm text-red-400 font-medium">Error</span>
          </>
        )}
        {status === 'unknown' && (
          <>
            <Clock size={16} className="text-gray-500" />
            <span className="text-sm text-gray-500">Unknown</span>
          </>
        )}
      </div>
    </div>
  );
}

export default function Health() {
  const [data, setData] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [schedulerResult, setSchedulerResult] = useState<string | null>(null);
  const [schedulerLoading, setSchedulerLoading] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [checkpointData, setCheckpointData] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [h, cp] = await Promise.allSettled([
        healthApi.check(),
        inbox.checkpoint(),
      ]);
      if (h.status === 'fulfilled') setData(h.value);
      else setError(h.reason?.message ?? 'Backend unreachable');
      if (cp.status === 'fulfilled') setCheckpointData(cp.value);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function runScheduler() {
    setSchedulerLoading(true);
    setSchedulerResult(null);
    try {
      const result = await scheduler.run();
      setSchedulerResult(JSON.stringify(result, null, 2));
    } catch (e) {
      setSchedulerResult(`Error: ${e instanceof Error ? e.message : 'failed'}`);
    } finally {
      setSchedulerLoading(false);
    }
  }

  async function syncNow() {
    setSyncLoading(true);
    setSyncResult(null);
    try {
      await inbox.sync();
      setSyncResult('Inbox sync triggered successfully');
    } catch (e) {
      setSyncResult(`Error: ${e instanceof Error ? e.message : 'failed'}`);
    } finally {
      setSyncLoading(false);
    }
  }

  const backendStatus = error ? 'error' : data ? 'ok' : 'unknown';
  const cp = checkpointData as { last_fetched_at?: string } | null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500">
          {data?.ts ? `Last checked: ${new Date(data.ts).toLocaleString()}` : 'Checking status…'}
        </p>
        <button
          onClick={load}
          disabled={loading}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors disabled:opacity-40"
        >
          {loading ? <Spinner className="w-4 h-4" /> : <RefreshCw size={14} />}
          Refresh
        </button>
      </div>

      {/* System status */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
        <h2 className="text-sm font-semibold text-gray-300 mb-3">System Status</h2>
        <StatusRow
          label="Backend API"
          status={backendStatus}
          detail={data ? `Environment: ${data.env} — port 3000` : error ?? undefined}
        />
        <StatusRow
          label="Database"
          status={backendStatus === 'ok' ? 'ok' : 'unknown'}
          detail="Prisma / SQLite — connected on startup"
        />
        <StatusRow
          label="Scheduler (Send)"
          status={backendStatus === 'ok' ? 'ok' : 'unknown'}
          detail="Runs every 10 minutes — approves and sends campaign drafts"
        />
        <StatusRow
          label="Inbox Scheduler"
          status={backendStatus === 'ok' ? 'ok' : 'unknown'}
          detail={
            cp?.last_fetched_at
              ? `Last sync: ${new Date(cp.last_fetched_at).toLocaleString()}`
              : 'Runs every 5 minutes — syncs Outlook inbox'
          }
        />
      </div>

      {/* Manual triggers */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
        <h2 className="text-sm font-semibold text-gray-300 mb-4">Manual Triggers</h2>
        <div className="space-y-4">
          {/* Run scheduler */}
          <div>
            <div className="flex items-center gap-3 mb-2">
              <button
                onClick={runScheduler}
                disabled={schedulerLoading}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600/20 text-indigo-400 hover:bg-indigo-600/30 text-sm font-medium disabled:opacity-40 transition-colors"
              >
                {schedulerLoading ? <Spinner className="w-4 h-4" /> : <Play size={14} />}
                Run Send Scheduler
              </button>
              <span className="text-xs text-gray-600">Triggers campaign email sends now</span>
            </div>
            {schedulerResult && (
              <pre className="bg-gray-800 rounded-lg p-3 text-xs text-gray-300 overflow-x-auto max-h-40">
                {schedulerResult}
              </pre>
            )}
          </div>

          {/* Sync inbox */}
          <div>
            <div className="flex items-center gap-3 mb-2">
              <button
                onClick={syncNow}
                disabled={syncLoading}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 text-sm font-medium disabled:opacity-40 transition-colors"
              >
                {syncLoading ? <Spinner className="w-4 h-4" /> : <RefreshCw size={14} />}
                Sync Inbox Now
              </button>
              <span className="text-xs text-gray-600">Fetches latest Outlook messages</span>
            </div>
            {syncResult && (
              <p className={`text-xs px-3 py-2 rounded-lg ${
                syncResult.includes('Error')
                  ? 'bg-red-500/10 text-red-400'
                  : 'bg-emerald-500/10 text-emerald-400'
              }`}>
                {syncResult}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* API info */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
        <h2 className="text-sm font-semibold text-gray-300 mb-3">API Endpoints</h2>
        <div className="space-y-1 font-mono text-xs text-gray-500">
          {[
            'GET  /api/dashboard/overview',
            'GET  /api/dashboard/campaigns',
            'GET  /api/dashboard/funnel',
            'GET  /api/dashboard/review',
            'GET  /api/dashboard/activity',
            'GET  /api/leads',
            'GET  /api/campaigns',
            'GET  /api/drafts',
            'POST /api/drafts/:id/approve',
            'POST /api/drafts/:id/send',
            'POST /api/drafts/:id/cancel',
            'GET  /api/inbox/events',
            'POST /api/inbox/sync',
            'GET  /api/replies/pending-review',
            'POST /api/replies/:id/approve-classification',
            'POST /api/replies/:id/reject-classification',
            'POST /api/replies/classify-pending',
            'POST /api/replies/generate-drafts',
            'POST /api/scheduler/run',
            'GET  /health',
          ].map((ep) => (
            <div key={ep} className="flex items-center gap-2">
              <span className={
                ep.startsWith('POST') ? 'text-amber-500' : 'text-indigo-500'
              }>
                {ep.split(' ')[0]}
              </span>
              <span>{ep.split(' ').slice(1).join(' ')}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
