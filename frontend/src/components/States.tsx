import { Loader2, AlertCircle, Inbox } from 'lucide-react';

export function Spinner({ className = '' }: { className?: string }) {
  return <Loader2 className={`animate-spin ${className}`} />;
}

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-gray-500 gap-3">
      <Spinner className="w-6 h-6" />
      <p className="text-sm">{label}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center gap-3">
      <AlertCircle className="w-8 h-8 text-red-400" />
      <p className="text-sm text-gray-400 max-w-sm">{message}</p>
      {onRetry && (
        <button
          onClick={onRetry}
          className="mt-1 text-xs text-indigo-400 hover:text-indigo-300 underline"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({ label = 'No data found' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-gray-600 gap-3">
      <Inbox className="w-8 h-8" />
      <p className="text-sm">{label}</p>
    </div>
  );
}
