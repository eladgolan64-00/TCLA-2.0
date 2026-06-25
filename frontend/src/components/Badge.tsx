type BadgeVariant = 'default' | 'green' | 'amber' | 'red' | 'blue' | 'indigo' | 'purple' | 'gray';

const VARIANTS: Record<BadgeVariant, string> = {
  default: 'bg-gray-700 text-gray-300',
  green: 'bg-emerald-500/20 text-emerald-400',
  amber: 'bg-amber-500/20 text-amber-400',
  red: 'bg-red-500/20 text-red-400',
  blue: 'bg-blue-500/20 text-blue-400',
  indigo: 'bg-indigo-500/20 text-indigo-400',
  purple: 'bg-purple-500/20 text-purple-400',
  gray: 'bg-gray-700/60 text-gray-400',
};

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  className?: string;
}

export function Badge({ children, variant = 'default', className = '' }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${VARIANTS[variant]} ${className}`}
    >
      {children}
    </span>
  );
}

// Temperature badge
export function TempBadge({ temp }: { temp: string }) {
  const map: Record<string, BadgeVariant> = {
    hot: 'red',
    warm: 'amber',
    cold: 'blue',
  };
  return <Badge variant={map[temp] ?? 'gray'}>{temp}</Badge>;
}

// Lead status badge
export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, BadgeVariant> = {
    New: 'gray',
    'In Sequence': 'indigo',
    Replied: 'blue',
    Interested: 'green',
    Clarifying: 'blue',
    'Soft Opportunity': 'amber',
    'Meeting Scheduling': 'amber',
    'Meeting Scheduled': 'green',
    'RFP Requested': 'purple',
    'Not Interested': 'red',
    Bounce: 'red',
    'Do Not Contact': 'red',
    'Closed Won': 'green',
  };
  return <Badge variant={map[status] ?? 'gray'}>{status}</Badge>;
}

// Campaign status badge
export function CampaignStatusBadge({ status }: { status: string }) {
  const map: Record<string, BadgeVariant> = {
    active: 'green',
    paused: 'amber',
    draft: 'gray',
    completed: 'blue',
    archived: 'gray',
  };
  return <Badge variant={map[status] ?? 'gray'}>{status}</Badge>;
}

// Draft status badge
export function DraftStatusBadge({ status }: { status: string }) {
  const map: Record<string, BadgeVariant> = {
    pending: 'amber',
    approved: 'blue',
    sending: 'indigo',
    sent: 'green',
    failed: 'red',
    cancelled: 'gray',
  };
  return <Badge variant={map[status] ?? 'gray'}>{status}</Badge>;
}

// Classification badge
export function ClassificationBadge({ classification }: { classification: string | null }) {
  if (!classification) return <span className="text-gray-600 text-xs">—</span>;
  const map: Record<string, BadgeVariant> = {
    interested: 'green',
    clarifying: 'blue',
    soft_opportunity: 'amber',
    meeting_intent: 'purple',
    rfp_requested: 'purple',
    not_interested: 'red',
    out_of_office: 'gray',
    bounce: 'red',
    unsubscribe: 'red',
    unknown: 'gray',
  };
  return <Badge variant={map[classification] ?? 'gray'}>{classification.replace(/_/g, ' ')}</Badge>;
}

// Event type badge
export function EventTypeBadge({ type }: { type: string }) {
  const map: Record<string, BadgeVariant> = {
    sent: 'indigo',
    reply: 'green',
    bounce: 'red',
    out_of_office: 'amber',
  };
  return <Badge variant={map[type] ?? 'gray'}>{type.replace(/_/g, ' ')}</Badge>;
}
