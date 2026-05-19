import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import authRouter from './routes/auth';
import documentsRouter from './routes/documents';
import notesRouter from './routes/notes';
import tasksRouter from './routes/tasks';
import dashboardRouter from './routes/dashboard';
import adminRouter from './routes/admin';

const app = express();

// --- Security headers (Part 7) ---
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // allow signed-URL file reads from RN client
  })
);

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// --- Rate limits (Part 7) ---
// Strict on auth (defense against credential stuffing). Reasonable on the rest.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests' },
});
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests' },
});

app.get('/health', (_req, res) => res.json({ ok: true, service: 'lifedocs-server' }));

app.use('/auth', authLimiter, authRouter);
app.use('/documents', apiLimiter, documentsRouter);
app.use('/notes', apiLimiter, notesRouter);
app.use('/tasks', apiLimiter, tasksRouter);
app.use('/dashboard', apiLimiter, dashboardRouter);
app.use('/admin', apiLimiter, adminRouter);

// Multer file-validation errors → 400 with a clear code
app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'file_too_large', maxBytes: 10 * 1024 * 1024 });
  }
  if (err?.message === 'UNSUPPORTED_FILE_TYPE') {
    return res.status(400).json({ error: 'unsupported_file_type', allowed: ['jpg', 'png', 'pdf'] });
  }
  return next(err);
});

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'server_error' });
});

const port = Number(process.env.PORT) || 4000;
app.listen(port, '0.0.0.0', () => {
  console.log(`LifeDocs server listening on :${port}`);
});
