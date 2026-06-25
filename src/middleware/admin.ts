import type { Request, Response, NextFunction } from 'express';

export function adminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = process.env.SETTINGS_ADMIN_TOKEN;
  if (!token) {
    res.status(503).json({ error: 'Settings not available — SETTINGS_ADMIN_TOKEN not configured in .env' });
    return;
  }
  const auth = req.headers.authorization;
  if (!auth || auth !== `Bearer ${token}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}
