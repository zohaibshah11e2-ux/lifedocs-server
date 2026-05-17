import fs from 'fs';
import path from 'path';

export type UserRow = {
  id: number;
  email: string;
  password: string;
  name: string | null;
  created_at: number;
};

export type RefreshTokenRow = {
  id: number;
  user_id: number;
  token_hash: string;
  remember_me: 0 | 1;
  expires_at: number;
  revoked: 0 | 1;
  created_at: number;
};

/**
 * Document row — field names mirror the MongoDB schema in the spec so the
 * eventual swap to Mongoose is field-for-field. `deletedAt = null` means
 * not deleted (soft delete pattern).
 */
export type DocumentRow = {
  id: string;
  userId: number;
  title: string;
  description: string | null;
  categoryId: string;
  tags: string[];
  issueDate: string | null;   // ISO yyyy-mm-dd or null
  expiryDate: string | null;
  fileUrl: string | null;     // S3 / local-storage path; signed URL is derived at read time
  createdAt: number;          // ms epoch
  updatedAt: number;          // ms epoch
  deletedAt: number | null;
};

/** Note row — spec fields: title, description, userId */
export type NoteRow = {
  id: string;
  userId: number;
  title: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

/** Task row — spec fields: title, time, completed, userId */
export type TaskRow = {
  id: string;
  userId: number;
  title: string;
  time: string | null;          // ISO datetime; nullable for "no specific time"
  completed: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

type DbShape = {
  users: UserRow[];
  refresh_tokens: RefreshTokenRow[];
  documents: DocumentRow[];
  notes: NoteRow[];
  tasks: TaskRow[];
  counters: { user: number; refresh: number };
};

const DB_PATH = path.join(process.cwd(), 'data.json');

function load(): DbShape {
  if (!fs.existsSync(DB_PATH)) {
    return { users: [], refresh_tokens: [], documents: [], notes: [], tasks: [], counters: { user: 0, refresh: 0 } };
  }
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch {
    return { users: [], refresh_tokens: [], documents: [], notes: [], tasks: [], counters: { user: 0, refresh: 0 } };
  }
}

let state: DbShape = load();

// Backfill for older data files
if (!state.documents) state.documents = [];
if (!state.notes) state.notes = [];
if (!state.tasks) state.tasks = [];

function persist() {
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DB_PATH);
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export const users = {
  findByEmail(email: string): UserRow | undefined {
    return state.users.find((u) => u.email === email);
  },
  findById(id: number): UserRow | undefined {
    return state.users.find((u) => u.id === id);
  },
  insert(input: { email: string; password: string; name: string | null }): UserRow {
    const id = ++state.counters.user;
    const row: UserRow = {
      id,
      email: input.email,
      password: input.password,
      name: input.name,
      created_at: nowSec(),
    };
    state.users.push(row);
    persist();
    return row;
  },
  updatePassword(email: string, newHash: string): boolean {
    const user = state.users.find((u) => u.email === email);
    if (!user) return false;
    user.password = newHash;
    persist();
    return true;
  },
  updateProfile(
    id: number,
    patch: { name?: string | null; email?: string },
  ): UserRow | undefined {
    const user = state.users.find((u) => u.id === id);
    if (!user) return undefined;
    if (patch.name !== undefined) user.name = patch.name;
    if (patch.email !== undefined) user.email = patch.email;
    persist();
    return user;
  },
};

export const refreshTokens = {
  insert(input: {
    userId: number;
    tokenHash: string;
    rememberMe: boolean;
    expiresAt: number;
  }): RefreshTokenRow {
    const id = ++state.counters.refresh;
    const row: RefreshTokenRow = {
      id,
      user_id: input.userId,
      token_hash: input.tokenHash,
      remember_me: input.rememberMe ? 1 : 0,
      expires_at: input.expiresAt,
      revoked: 0,
      created_at: nowSec(),
    };
    state.refresh_tokens.push(row);
    persist();
    return row;
  },
  findByHash(hash: string): RefreshTokenRow | undefined {
    return state.refresh_tokens.find((r) => r.token_hash === hash);
  },
  revokeByHash(hash: string) {
    const row = state.refresh_tokens.find((r) => r.token_hash === hash);
    if (row) {
      row.revoked = 1;
      persist();
    }
  },
  revokeById(id: number) {
    const row = state.refresh_tokens.find((r) => r.id === id);
    if (row) {
      row.revoked = 1;
      persist();
    }
  },
  revokeAllForUser(userId: number) {
    let changed = false;
    for (const r of state.refresh_tokens) {
      if (r.user_id === userId && !r.revoked) {
        r.revoked = 1;
        changed = true;
      }
    }
    if (changed) persist();
  },
};

export const documents = {
  insert(input: {
    userId: number;
    title: string;
    description?: string | null;
    categoryId: string;
    tags?: string[];
    issueDate?: string | null;
    expiryDate?: string | null;
    fileUrl?: string | null;
  }): DocumentRow {
    const now = Date.now();
    const row: DocumentRow = {
      id: `doc_${now}_${Math.random().toString(36).slice(2, 8)}`,
      userId: input.userId,
      title: input.title,
      description: input.description ?? null,
      categoryId: input.categoryId,
      tags: input.tags ?? [],
      issueDate: input.issueDate ?? null,
      expiryDate: input.expiryDate ?? null,
      fileUrl: input.fileUrl ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    state.documents.push(row);
    persist();
    return row;
  },
  /**
   * List for a user.
   * - Without `sinceMs`: returns only active rows (deletedAt === null), newest first.
   * - With `sinceMs`: returns ALL rows (including soft-deleted) whose updatedAt
   *   is >= sinceMs — so the offline client can apply or remove them locally.
   */
  listForUser(
    userId: number,
    opts?: { limit?: number; sinceMs?: number }
  ): DocumentRow[] {
    let rows = state.documents.filter((d) => d.userId === userId);
    if (opts?.sinceMs !== undefined) {
      rows = rows.filter((d) => d.updatedAt >= opts.sinceMs!);
    } else {
      rows = rows.filter((d) => d.deletedAt === null);
    }
    rows = rows.sort((a, b) => b.updatedAt - a.updatedAt);
    if (opts?.limit !== undefined) rows = rows.slice(0, opts.limit);
    return rows;
  },
  findById(id: string): DocumentRow | undefined {
    return state.documents.find((d) => d.id === id);
  },
  countActiveForUser(userId: number): number {
    return state.documents.filter((d) => d.userId === userId && d.deletedAt === null).length;
  },
  countByCategoryForUser(userId: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of state.documents) {
      if (d.userId !== userId || d.deletedAt !== null) continue;
      out[d.categoryId] = (out[d.categoryId] ?? 0) + 1;
    }
    return out;
  },
  update(id: string, patch: Partial<Pick<DocumentRow, 'title' | 'description' | 'categoryId' | 'tags' | 'issueDate' | 'expiryDate' | 'fileUrl'>>): DocumentRow | undefined {
    const row = state.documents.find((d) => d.id === id && d.deletedAt === null);
    if (!row) return undefined;
    Object.assign(row, patch, { updatedAt: Date.now() });
    persist();
    return row;
  },
  softDelete(id: string): boolean {
    const row = state.documents.find((d) => d.id === id);
    if (!row || row.deletedAt !== null) return false;
    row.deletedAt = Date.now();
    row.updatedAt = row.deletedAt;
    persist();
    return true;
  },
  /** Bump updatedAt without changing any field — used to record "opened" activity. */
  touch(id: string, userId: number): DocumentRow | undefined {
    const row = state.documents.find(
      (d) => d.id === id && d.userId === userId && d.deletedAt === null
    );
    if (!row) return undefined;
    row.updatedAt = Date.now();
    persist();
    return row;
  },
};

function genId(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export const notes = {
  insert(input: { userId: number; title: string; description: string }): NoteRow {
    const now = Date.now();
    const row: NoteRow = {
      id: genId('note'),
      userId: input.userId,
      title: input.title,
      description: input.description,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    state.notes.push(row);
    persist();
    return row;
  },
  listForUser(userId: number, opts?: { limit?: number; sinceMs?: number; q?: string }): NoteRow[] {
    let rows = state.notes.filter((n) => n.userId === userId);
    if (opts?.sinceMs !== undefined) {
      rows = rows.filter((n) => n.updatedAt >= opts.sinceMs!);
    } else {
      rows = rows.filter((n) => n.deletedAt === null);
    }
    if (opts?.q) {
      const q = opts.q.toLowerCase();
      rows = rows.filter(
        (n) => n.title.toLowerCase().includes(q) || n.description.toLowerCase().includes(q)
      );
    }
    rows = rows.sort((a, b) => b.updatedAt - a.updatedAt);
    if (opts?.limit !== undefined) rows = rows.slice(0, opts.limit);
    return rows;
  },
  findById(id: string): NoteRow | undefined {
    return state.notes.find((n) => n.id === id);
  },
  update(id: string, patch: Partial<Pick<NoteRow, 'title' | 'description'>>): NoteRow | undefined {
    const row = state.notes.find((n) => n.id === id && n.deletedAt === null);
    if (!row) return undefined;
    Object.assign(row, patch, { updatedAt: Date.now() });
    persist();
    return row;
  },
  softDelete(id: string): boolean {
    const row = state.notes.find((n) => n.id === id);
    if (!row || row.deletedAt !== null) return false;
    row.deletedAt = Date.now();
    row.updatedAt = row.deletedAt;
    persist();
    return true;
  },
};

export const tasks = {
  insert(input: { userId: number; title: string; time?: string | null; completed?: boolean }): TaskRow {
    const now = Date.now();
    const row: TaskRow = {
      id: genId('task'),
      userId: input.userId,
      title: input.title,
      time: input.time ?? null,
      completed: input.completed ?? false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    state.tasks.push(row);
    persist();
    return row;
  },
  listForUser(userId: number, opts?: { limit?: number; sinceMs?: number; q?: string; today?: boolean }): TaskRow[] {
    let rows = state.tasks.filter((t) => t.userId === userId);
    if (opts?.sinceMs !== undefined) {
      rows = rows.filter((t) => t.updatedAt >= opts.sinceMs!);
    } else {
      rows = rows.filter((t) => t.deletedAt === null);
    }
    if (opts?.q) {
      const q = opts.q.toLowerCase();
      rows = rows.filter((t) => t.title.toLowerCase().includes(q));
    }
    if (opts?.today) {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const end = new Date();
      end.setHours(23, 59, 59, 999);
      const sMs = start.getTime();
      const eMs = end.getTime();
      rows = rows.filter((t) => {
        if (t.deletedAt !== null) return false;
        // either due today (time field) or created today
        if (t.time) {
          const ts = Date.parse(t.time);
          if (!Number.isNaN(ts) && ts >= sMs && ts <= eMs) return true;
        }
        return t.createdAt >= sMs && t.createdAt <= eMs;
      });
    }
    rows = rows.sort((a, b) => b.updatedAt - a.updatedAt);
    if (opts?.limit !== undefined) rows = rows.slice(0, opts.limit);
    return rows;
  },
  findById(id: string): TaskRow | undefined {
    return state.tasks.find((t) => t.id === id);
  },
  update(id: string, patch: Partial<Pick<TaskRow, 'title' | 'time' | 'completed'>>): TaskRow | undefined {
    const row = state.tasks.find((t) => t.id === id && t.deletedAt === null);
    if (!row) return undefined;
    Object.assign(row, patch, { updatedAt: Date.now() });
    persist();
    return row;
  },
  softDelete(id: string): boolean {
    const row = state.tasks.find((t) => t.id === id);
    if (!row || row.deletedAt !== null) return false;
    row.deletedAt = Date.now();
    row.updatedAt = row.deletedAt;
    persist();
    return true;
  },
};
