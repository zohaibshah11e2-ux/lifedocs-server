import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const router = Router();

const DB_PATH = path.join(process.cwd(), 'data.json');

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return next();

  const provided = req.header('x-admin-password') ?? '';
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  return next();
}

function readData() {
  if (!fs.existsSync(DB_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch {
    return {};
  }
}

router.get('/users', requireAdmin, (_req, res) => {
  const data = readData();
  res.json({ users: data.users ?? [] });
});

router.get('/data', requireAdmin, (_req, res) => {
  res.json(readData());
});

export default router;
