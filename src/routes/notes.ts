import { Router } from 'express';
import { z } from 'zod';
import { notes } from '../lib/db';
import { requireAuth } from '../middleware/requireAuth';
import { listQuerySchema, syncMeta } from '../lib/sync';

const router = Router();

const createSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().max(2000).optional().default(''),
});

const updateSchema = z
  .object({
    title: z.string().min(1).max(120).optional(),
    description: z.string().max(2000).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'no fields to update' });

router.use(requireAuth);

router.get('/', (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_query', details: parsed.error.flatten() });
  }
  const userId = req.user!.sub;
  const rows = notes.listForUser(userId, parsed.data);
  return res.json({ notes: rows, count: rows.length, ...syncMeta() });
});

router.get('/:id', (req, res) => {
  const userId = req.user!.sub;
  const row = notes.findById(req.params.id);
  if (!row || row.deletedAt !== null) return res.status(404).json({ error: 'not_found' });
  if (row.userId !== userId) return res.status(403).json({ error: 'forbidden' });
  return res.json({ note: row });
});

router.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
  }
  const created = notes.insert({ userId: req.user!.sub, ...parsed.data });
  return res.status(201).json({ note: created });
});

router.patch('/:id', (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
  }
  const existing = notes.findById(req.params.id);
  if (!existing || existing.deletedAt !== null) return res.status(404).json({ error: 'not_found' });
  if (existing.userId !== req.user!.sub) return res.status(403).json({ error: 'forbidden' });
  const updated = notes.update(req.params.id, parsed.data);
  return res.json({ note: updated });
});

router.delete('/:id', (req, res) => {
  const existing = notes.findById(req.params.id);
  if (!existing || existing.deletedAt !== null) return res.status(404).json({ error: 'not_found' });
  if (existing.userId !== req.user!.sub) return res.status(403).json({ error: 'forbidden' });
  notes.softDelete(req.params.id);
  return res.json({ ok: true });
});

export default router;
