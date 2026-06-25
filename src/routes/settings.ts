import { Router } from 'express';
import { adminAuth } from '../middleware/admin';
import { getSettingsForApi, updateSettings } from '../services/settings.service';

const router = Router();

// GET /api/settings — returns all settings (sensitive values masked)
router.get('/', adminAuth, async (_req, res) => {
  const data = await getSettingsForApi();
  res.json(data);
});

// PATCH /api/settings — update one or more settings
// Body: { updates: Record<string, string> }
// Sensitive fields containing the mask sentinel are silently skipped.
router.patch('/', adminAuth, async (req, res) => {
  const { updates } = req.body as { updates?: Record<string, string> };
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    res.status(400).json({ error: 'Body must be { updates: Record<string, string> }' });
    return;
  }
  await updateSettings(updates);
  const data = await getSettingsForApi();
  res.json(data);
});

export default router;
