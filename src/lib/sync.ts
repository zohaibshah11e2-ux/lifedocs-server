import { z } from 'zod';

/**
 * Shared query schema for any list endpoint that supports pagination + sync.
 * - `limit`   — page size, 1..100
 * - `sinceMs` — ms epoch; when set, list returns rows whose updatedAt >= sinceMs
 *               INCLUDING soft-deleted rows so the offline client can apply
 *               removals locally
 * - `q`       — free-text search on title/description (lightweight)
 */
export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sinceMs: z.coerce.number().int().min(0).optional(),
  q: z.string().min(1).max(100).optional(),
});

export type ListQuery = z.infer<typeof listQuerySchema>;

/** Server "now" returned alongside list responses; clients persist this as
 *  their next `lastSync` watermark. */
export function syncMeta() {
  return { serverTime: Date.now() };
}
