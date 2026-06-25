import { Router } from 'express';
import { getAuthUrl, handleCallback, isOAuthConfigured } from '../services/outlook-token.service';
import { logger } from '../logger';

const router = Router();

// Step 1: redirect user to Microsoft login
router.get('/outlook', (_req, res) => {
  if (!isOAuthConfigured()) {
    return res.status(400).json({
      error: 'Outlook credentials not configured — set Client ID, Secret, and Tenant ID in Settings',
    });
  }
  res.redirect(getAuthUrl());
});

// Step 2: Microsoft redirects back here with ?code=...
router.get('/outlook/callback', async (req, res) => {
  const code  = req.query.code  as string | undefined;
  const error = req.query.error as string | undefined;

  if (error || !code) {
    const description = req.query.error_description as string ?? error ?? 'unknown';
    logger.error('[OAUTH] Callback error from Microsoft', { error, description });
    return res.redirect(`http://localhost:5173/settings?auth_error=${encodeURIComponent(description)}`);
  }

  try {
    await handleCallback(code);
    res.redirect('http://localhost:5173/settings?auth_success=1');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('[OAUTH] Token exchange failed', { error: message });
    res.redirect(`http://localhost:5173/settings?auth_error=${encodeURIComponent(message)}`);
  }
});

export default router;
