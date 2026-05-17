import { Router } from 'express';
import { z } from 'zod';
import { tasks } from '../lib/db';
import { requireAuth } from '../middleware/requireAuth';
import { listQuerySchema, syncMeta } from '../lib/sync';

const router = Router();

const createSchema = z.object({
  title: z.string().min(1).max(200),
  time: z.string().datetime().nullable().optional(),
  completed: z.boolean().optional().default(false),
});

const updateSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    time: z.string().datetime().nullable().optional(),
    completed: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'no fields to update' });

const listExtras = listQuerySchema.extend({
  today: z.coerce.boolean().optional(),
});

router.use(requireAuth);

router.get('/', (req, res) => {
  const parsed = listExtras.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_query', details: parsed.error.flatten() });
  }
  const userId = req.user!.sub;
  const rows = tasks.listForUser(userId, parsed.data);
  return res.json({ tasks: rows, count: rows.length, ...syncMeta() });
});

router.get('/:id', (req, res) => {
  const userId = req.user!.sub;
  const row = tasks.findById(req.params.id);
  if (!row || row.deletedAt !== null) return res.status(404).json({ error: 'not_found' });
  if (row.userId !== userId) return res.status(403).json({ error: 'forbidden' });
  return res.json({ task: row });
});

router.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
  }
  const created = tasks.insert({ userId: req.user!.sub, ...parsed.data });
  return res.status(201).json({ task: created });
});

router.patch('/:id', (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
  }
  const existing = tasks.findById(req.params.id);
  if (!existing || existing.deletedAt !== null) return res.status(404).json({ error: 'not_found' });
  if (existing.userId !== req.user!.sub) return res.status(403).json({ error: 'forbidden' });
  const updated = tasks.update(req.params.id, parsed.data);
  return res.json({ task: updated });
});

router.delete('/:id', (req, res) => {
  const existing = tasks.findById(req.params.id);
  if (!existing || existing.deletedAt !== null) return res.status(404).json({ error: 'not_found' });
  if (existing.userId !== req.user!.sub) return res.status(403).json({ error: 'forbidden' });
  tasks.softDelete(req.params.id);
  return res.json({ ok: true });
});

export default router;
