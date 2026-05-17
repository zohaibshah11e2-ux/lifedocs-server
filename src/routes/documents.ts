import { Router } from 'express';
import { z } from 'zod';
import { documents } from '../lib/db';
import { requireAuth } from '../middleware/requireAuth';

const router = Router();

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sinceMs: z.coerce.number().int().min(0).optional(),
});

/**
 * GET /documents
 * Auth required. Returns the logged-in user's active documents, newest first.
 *
 * Query:
 *   limit   — max rows (1..100)
 *   sinceMs — only docs with updatedAt >= sinceMs (for offline sync later)
 */
router.get('/', requireAuth, (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_query', details: parsed.error.flatten() });
  }
  const userId = req.user!.sub;
  const rows = documents.listForUser(userId, parsed.data);
  return res.json({
    documents: rows,
    count: rows.length,
    limit: parsed.data.limit ?? null,
  });
});

/**
 * POST /documents/:id/touch
 * Records that the user "opened" the document — bumps updatedAt
 * so it floats to the top of the Last Activity list.
 */
router.post('/:id/touch', requireAuth, (req, res) => {
  const userId = req.user!.sub;
  const row = documents.touch(req.params.id, userId);
  if (!row) return res.status(404).json({ error: 'not_found' });
  return res.json({ ok: true, updatedAt: row.updatedAt });
});

export default router;
