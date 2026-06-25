interface StatCardProps {
  label: string;
  value: number | string;
  sub?: string;
  accent?: 'default' | 'green' | 'amber' | 'red' | 'indigo' | 'blue';
}

const ACCENTS = {
  default: 'text-white',
  green: 'text-emerald-400',
  amber: 'text-amber-400',
  red: 'text-red-400',
  indigo: 'text-indigo-400',
  blue: 'text-blue-400',
};

export default function StatCard({ label, value, sub, accent = 'default' }: StatCardProps) {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
      <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${ACCENTS[accent]}`}>{value}</p>
      {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
    </div>
  );
}
