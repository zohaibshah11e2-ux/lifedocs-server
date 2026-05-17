import { Router } from 'express';
import { documents, tasks } from '../lib/db';
import { requireAuth } from '../middleware/requireAuth';
import { syncMeta } from '../lib/sync';

const router = Router();

/**
 * GET /dashboard
 * One round trip for the Home screen: recent docs (metadata only — no images),
 * total docs count, per-category counts, today's tasks. Lightweight + cacheable.
 */
router.get('/', requireAuth, (req, res) => {
  const userId = req.user!.sub;

  const recentDocsFull = documents.listForUser(userId, { limit: 5 });
  // Metadata only (drop tags/dates/fileUrl bulk to keep payload light)
  const recentDocuments = recentDocsFull.map((d) => ({
    id: d.id,
    title: d.title,
    description: d.description,
    categoryId: d.categoryId,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  }));

  const totalDocuments = documents.countActiveForUser(userId);
  const categoryCounts = documents.countByCategoryForUser(userId);

  const todayTasks = tasks.listForUser(userId, { today: true, limit: 20 }).map((t) => ({
    id: t.id,
    title: t.title,
    time: t.time,
    completed: t.completed,
  }));

  // Cache-friendly: short max-age + must-revalidate so the client can serve
  // a stale copy briefly while a fresh fetch is in flight.
  res.set('Cache-Control', 'private, max-age=15, must-revalidate');

  return res.json({
    recentDocuments,
    totalDocuments,
    categoryCounts,
    todayTasks,
    ...syncMeta(),
  });
});

export default router;
