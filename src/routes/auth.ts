import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { users } from '../lib/db';
import {
  signAccessToken,
  issueRefreshToken,
  consumeRefreshToken,
  revokeRefreshToken,
} from '../lib/tokens';
import { requireAuth } from '../middleware/requireAuth';

const router = Router();

// ── In-memory OTP store (email → { otp, expiresAt }) ─────────────────────────
// OTPs expire after 10 minutes. No external email service needed for dev.
const otpStore = new Map<string, { otp: string; expiresAt: number }>();

function generateOtp(): string {
  return String(Math.floor(1000 + Math.random() * 9000)); // 4-digit: 1000–9999
}

const registerSchema = z
  .object({
    email: z.string().email().toLowerCase(),
    password: z.string().min(8).max(128),
    repeatPassword: z.string().min(8).max(128),
    name: z.string().min(1).max(80).optional(),
  })
  .refine((d) => d.password === d.repeatPassword, {
    message: 'passwords do not match',
    path: ['repeatPassword'],
  });

const loginSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().optional().default(false),
});

const refreshSchema = z.object({ refreshToken: z.string().min(10) });
const logoutSchema = z.object({ refreshToken: z.string().min(10).optional() });

router.post('/register', (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
  }
  const { email, password, name } = parsed.data;

  if (users.findByEmail(email)) return res.status(409).json({ error: 'email_taken' });

  const hash = bcrypt.hashSync(password, 12);
  const user = users.insert({ email, password: hash, name: name ?? null });

  const rememberMe = false;
  const accessToken = signAccessToken({ id: user.id, email: user.email }, rememberMe);
  return res.status(201).json({
    accessToken,
    refreshToken: null,
    rememberMe,
    user: { id: user.id, email: user.email, name: user.name },
  });
});

router.post('/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
  }
  const { email, password, rememberMe } = parsed.data;

  const user = users.findByEmail(email);
  if (!user) return res.status(401).json({ error: 'invalid_credentials' });

  const ok = bcrypt.compareSync(password, user.password);
  if (!ok) return res.status(401).json({ error: 'invalid_credentials' });

  const accessToken = signAccessToken({ id: user.id, email: user.email }, rememberMe);
  const refreshToken = rememberMe ? issueRefreshToken(user.id, true) : null;

  return res.json({
    accessToken,
    refreshToken,
    rememberMe,
    user: { id: user.id, email: user.email, name: user.name },
  });
});

router.post('/refresh', (req, res) => {
  const parsed = refreshSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_input' });

  try {
    const { userId, rememberMe } = consumeRefreshToken(parsed.data.refreshToken);
    const user = users.findById(userId);
    if (!user) return res.status(401).json({ error: 'user_not_found' });

    const accessToken = signAccessToken({ id: user.id, email: user.email }, rememberMe);
    const refreshToken = issueRefreshToken(user.id, rememberMe);
    return res.json({
      accessToken,
      refreshToken,
      rememberMe,
      user: { id: user.id, email: user.email, name: user.name },
    });
  } catch (err: any) {
    return res.status(401).json({ error: 'invalid_refresh', reason: err?.message });
  }
});

router.post('/logout', (req, res) => {
  const parsed = logoutSchema.safeParse(req.body);
  if (parsed.success && parsed.data.refreshToken) {
    try {
      revokeRefreshToken(parsed.data.refreshToken);
    } catch {
      /* ignore */
    }
  }
  return res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  const u = req.user!;
  const user = users.findById(u.sub);
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  return res.json({
    user: { id: user.id, email: user.email, name: user.name },
    rememberMe: u.rememberMe,
  });
});

// ── POST /auth/update-profile ─────────────────────────────────────────────────
const updateProfileSchema = z.object({
  name: z.union([z.string().min(1).max(80), z.null()]).optional(),
  email: z.string().email().toLowerCase().optional(),
});

router.post('/update-profile', requireAuth, (req, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const userId = req.user!.sub;
  const { name, email } = parsed.data;

  // Email must remain unique
  if (email) {
    const existing = users.findByEmail(email);
    if (existing && existing.id !== userId) {
      return res.status(409).json({ error: 'email_taken' });
    }
  }

  const updated = users.updateProfile(userId, { name, email });
  if (!updated) return res.status(404).json({ error: 'user_not_found' });

  return res.json({
    user: { id: updated.id, email: updated.email, name: updated.name },
  });
});

// ── POST /auth/update-password ────────────────────────────────────────────────
const updatePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

router.post('/update-password', requireAuth, (req, res) => {
  const parsed = updatePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const userId = req.user!.sub;
  const { currentPassword, newPassword } = parsed.data;

  const user = users.findById(userId);
  if (!user) return res.status(404).json({ error: 'user_not_found' });

  const ok = bcrypt.compareSync(currentPassword, user.password);
  if (!ok) return res.status(401).json({ error: 'invalid_current_password' });

  const newHash = bcrypt.hashSync(newPassword, 12);
  users.updatePassword(user.email, newHash);

  return res.json({ ok: true });
});

// ── POST /auth/forgot-password ────────────────────────────────────────────────
// Generates a 4-digit OTP and stores it for 10 minutes.
// In development the OTP is returned in the response so it can be tested
// without a real email service. In production you would email it instead.
const forgotSchema = z.object({ email: z.string().email().toLowerCase() });

router.post('/forgot-password', (req, res) => {
  const parsed = forgotSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const { email } = parsed.data;

  const user = users.findByEmail(email);
  if (!user) {
    // Don't reveal whether the email exists — still return 200
    // but send a dummy response so enumeration is harder.
    return res.json({ ok: true });
  }

  const otp = generateOtp();
  otpStore.set(email, { otp, expiresAt: Date.now() + 10 * 60 * 1000 });

  // Log OTP to server console for testing
  console.log(`[LifeDocs] Forgot-password OTP for ${email}: ${otp}`);

  // Return OTP in response (dev convenience — remove / replace with email in prod)
  return res.json({ ok: true, otp });
});

// ── POST /auth/verify-otp ─────────────────────────────────────────────────────
const verifyOtpSchema = z.object({
  email: z.string().email().toLowerCase(),
  otp: z.string().length(4),
});

router.post('/verify-otp', (req, res) => {
  const parsed = verifyOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const { email, otp } = parsed.data;

  const stored = otpStore.get(email);
  if (!stored) return res.status(400).json({ error: 'invalid_otp' });
  if (Date.now() > stored.expiresAt) {
    otpStore.delete(email);
    return res.status(400).json({ error: 'expired_otp' });
  }
  if (stored.otp !== otp) return res.status(400).json({ error: 'invalid_otp' });

  return res.json({ ok: true });
});

// ── POST /auth/reset-password ─────────────────────────────────────────────────
const resetSchema = z.object({
  email: z.string().email().toLowerCase(),
  otp: z.string().length(4),
  newPassword: z.string().min(8).max(128),
});

router.post('/reset-password', (req, res) => {
  const parsed = resetSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const { email, otp, newPassword } = parsed.data;

  const stored = otpStore.get(email);
  if (!stored) return res.status(400).json({ error: 'invalid_otp' });
  if (Date.now() > stored.expiresAt) {
    otpStore.delete(email);
    return res.status(400).json({ error: 'expired_otp' });
  }
  if (stored.otp !== otp) return res.status(400).json({ error: 'invalid_otp' });

  const hash = bcrypt.hashSync(newPassword, 12);
  const updated = users.updatePassword(email, hash);
  if (!updated) return res.status(404).json({ error: 'user_not_found' });

  // Consume OTP so it can't be reused
  otpStore.delete(email);

  return res.json({ ok: true });
});

export default router;
