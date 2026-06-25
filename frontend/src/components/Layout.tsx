import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useEffect, useState, useCallback } from 'react';
import {
  LayoutDashboard,
  Megaphone,
  Users,
  FileText,
  ClipboardCheck,
  Inbox,
  Activity,
  Zap,
  Mail,
  Settings,
  BarChart2,
  BookOpen,
  Sun,
  Moon,
} from 'lucide-react';
import { dashboard, playbook } from '../lib/api';

const THEME_KEY = 'tcla_theme';

function useTheme() {
  const [isLight, setIsLight] = useState(() => {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === 'light';
  });

  useEffect(() => {
    if (isLight) {
      document.documentElement.classList.add('light');
    } else {
      document.documentElement.classList.remove('light');
    }
    localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark');
  }, [isLight]);

  return { isLight, toggle: () => setIsLight((v) => !v) };
}

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/campaigns', label: 'Campaigns', icon: Megaphone },
  { to: '/leads', label: 'Leads', icon: Users },
  { to: '/templates', label: 'Templates', icon: Mail },
  { to: '/drafts', label: 'Drafts', icon: FileText },
  { to: '/review', label: 'Review Queue', icon: ClipboardCheck },
  { to: '/inbox', label: 'Inbox Events', icon: Inbox },
  { to: '/activity', label: 'Activity', icon: Activity },
  { to: '/settings', label: 'Settings', icon: Settings },
  { to: '/playbook', label: 'Reply Playbook', icon: BookOpen },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/campaigns': 'Campaigns',
  '/campaign-dashboard': 'Campaign Dashboard',
  '/leads': 'Leads',
  '/templates': 'Templates',
  '/drafts': 'Drafts',
  '/review': 'Review Queue',
  '/inbox': 'Inbox Events',
  '/activity': 'Activity Feed',
  '/settings': 'Settings',
  '/playbook': 'Reply Playbook',
};

type BadgeKey = '/inbox' | '/drafts' | '/review' | '/playbook';
type BadgeCounts = Record<BadgeKey, number>;

const EMPTY_BADGES: BadgeCounts = { '/inbox': 0, '/drafts': 0, '/review': 0, '/playbook': 0 };

function useBadgeCounts() {
  const [counts, setCounts] = useState<BadgeCounts>(EMPTY_BADGES);

  const refresh = useCallback(async () => {
    try {
      const [review, playbookItems] = await Promise.all([
        dashboard.review(),
        playbook.listReviewItems({ status: 'new' }),
      ]);
      setCounts({
        '/inbox': review.unmatched_inbox_events,
        '/drafts': review.pending_reply_drafts,
        '/review': review.pending_classification_review,
        '/playbook': playbookItems.length,
      });
    } catch {
      // badges are non-critical — silently ignore errors
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 5_000);

    function handleVisibility() {
      if (document.visibilityState === 'visible') void refresh();
    }
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [refresh]);

  return counts;
}

function NavBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="ml-auto min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none px-1 shrink-0">
      {count > 99 ? '99+' : count}
    </span>
  );
}

export default function Layout() {
  const { pathname } = useLocation();
  const badgeCounts = useBadgeCounts();
  const { isLight, toggle } = useTheme();

  // Match campaign detail pages
  const isCampaignDetail = /^\/campaigns\/.+/.test(pathname);
  const title = isCampaignDetail ? 'Campaign Detail' : (PAGE_TITLES[pathname] ?? 'TCLA');

  return (
    <div className="flex h-screen bg-gray-950 text-gray-100 overflow-hidden">
      {/* Sidebar */}
      <aside className="w-60 flex-shrink-0 bg-gray-900 border-r border-gray-800 flex flex-col">
        {/* Logo */}
        <div className="h-16 flex items-center gap-2.5 px-5 border-b border-gray-800">
          <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center">
            <Zap size={15} className="text-white" />
          </div>
          <span className="font-semibold text-white tracking-tight">TCLA</span>
          <span className="text-gray-500 text-xs font-medium ml-auto">2.0</span>
        </div>

        {/* Nav */}
        <nav className="flex-1 py-4 px-3 space-y-0.5 overflow-y-auto">
          {NAV.map(({ to, label, icon: Icon, end }) => {
            const badge = badgeCounts[to as BadgeKey] ?? 0;
            const isCampaignsActive = to === '/campaigns' && (isCampaignDetail || pathname === '/campaigns');
            return (
              <div key={to}>
                <NavLink
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    [
                      'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
                      isActive || isCampaignsActive
                        ? 'bg-indigo-600/20 text-indigo-400 font-medium'
                        : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200',
                    ].join(' ')
                  }
                >
                  <Icon size={16} className="shrink-0" />
                  <span className="flex-1 truncate">{label}</span>
                  <NavBadge count={badge} />
                </NavLink>
                {to === '/campaigns' && (
                  <NavLink
                    to="/campaign-dashboard"
                    className={({ isActive }) =>
                      [
                        'flex items-center gap-3 pl-8 pr-3 py-1.5 rounded-lg text-sm transition-colors mt-0.5',
                        isActive
                          ? 'bg-indigo-600/15 text-indigo-400 font-medium'
                          : 'text-gray-500 hover:bg-gray-800 hover:text-gray-300',
                      ].join(' ')
                    }
                  >
                    <BarChart2 size={14} className="shrink-0" />
                    <span className="flex-1 truncate">Campaign Dashboard</span>
                  </NavLink>
                )}
              </div>
            );
          })}
        </nav>

        {/* Footer */}
        <div className="p-4 border-t border-gray-800">
          <p className="text-xs text-gray-600">Cold Email Automation</p>
        </div>
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Header */}
        <header className="h-16 flex-shrink-0 flex items-center px-6 bg-gray-900 border-b border-gray-800">
          <h1 className="text-base font-semibold text-white flex-1">{title}</h1>
          <button
            onClick={toggle}
            title={isLight ? 'מעבר למצב לילה' : 'מעבר למצב יום'}
            className="p-2 rounded-lg text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
          >
            {isLight ? <Moon size={16} /> : <Sun size={16} />}
          </button>
        </header>

        {/* Content */}
        <main className="flex-1 overflow-y-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
