import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Campaigns from './pages/Campaigns';
import CampaignDetail from './pages/CampaignDetail';
import Leads from './pages/Leads';
import Templates from './pages/Templates';
import Drafts from './pages/Drafts';
import ReviewQueue from './pages/ReviewQueue';
import InboxEvents from './pages/InboxEvents';
import ActivityFeed from './pages/ActivityFeed';
import Settings from './pages/Settings';
import CampaignDashboard from './pages/CampaignDashboard';
import ReplyPlaybook from './pages/ReplyPlaybook';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="campaigns" element={<Campaigns />} />
          <Route path="campaigns/:id" element={<CampaignDetail />} />
          <Route path="leads" element={<Leads />} />
          <Route path="templates" element={<Templates />} />
          <Route path="drafts" element={<Drafts />} />
          <Route path="review" element={<ReviewQueue />} />
          <Route path="inbox" element={<InboxEvents />} />
          <Route path="activity" element={<ActivityFeed />} />
          <Route path="settings" element={<Settings />} />
          <Route path="campaign-dashboard" element={<CampaignDashboard />} />
          <Route path="playbook" element={<ReplyPlaybook />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
