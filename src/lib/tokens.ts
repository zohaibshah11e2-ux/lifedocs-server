import jwt, { SignOptions } from 'jsonwebtoken';
import crypto from 'crypto';
import { refreshTokens } from './db';

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'dev-access-secret';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'dev-refresh-secret';

const ACCESS_TTL_REMEMBER = process.env.ACCESS_TTL_REMEMBER || '15m';
const ACCESS_TTL_NO_REMEMBER = process.env.ACCESS_TTL_NO_REMEMBER || '1h';
const REFRESH_TTL = process.env.REFRESH_TTL || '30d';

export type AccessPayload = { sub: number; email: string; rememberMe: boolean };
export type RefreshPayload = { sub: number; jti: string };

export function signAccessToken(user: { id: number; email: string }, rememberMe: boolean) {
  const payload: AccessPayload = { sub: user.id, email: user.email, rememberMe };
  const options: SignOptions = {
    expiresIn: (rememberMe ? ACCESS_TTL_REMEMBER : ACCESS_TTL_NO_REMEMBER) as SignOptions['expiresIn'],
  };
  return jwt.sign(payload, ACCESS_SECRET, options);
}

export function verifyAccessToken(token: string): AccessPayload {
  return jwt.verify(token, ACCESS_SECRET) as unknown as AccessPayload;
}

function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseTtlToMs(ttl: string): number {
  const m = ttl.match(/^(\d+)([smhd])$/);
  if (!m) return 30 * 24 * 60 * 60 * 1000;
  const n = parseInt(m[1], 10);
  const unit = m[2];
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  return n * mult;
}

export function issueRefreshToken(userId: number, rememberMe: boolean): string {
  const jti = crypto.randomUUID();
  const expiresMs = Date.now() + parseTtlToMs(REFRESH_TTL);
  const payload: RefreshPayload = { sub: userId, jti };
  const token = jwt.sign(payload, REFRESH_SECRET, {
    expiresIn: REFRESH_TTL as SignOptions['expiresIn'],
  });

  refreshTokens.insert({
    userId,
    tokenHash: hashToken(token),
    rememberMe,
    expiresAt: Math.floor(expiresMs / 1000),
  });

  return token;
}

export function consumeRefreshToken(token: string): { userId: number; rememberMe: boolean } {
  const decoded = jwt.verify(token, REFRESH_SECRET) as unknown as RefreshPayload;
  const row = refreshTokens.findByHash(hashToken(token));

  if (!row) throw new Error('refresh token not recognized');
  if (row.revoked) throw new Error('refresh token revoked');
  if (row.expires_at * 1000 < Date.now()) throw new Error('refresh token expired');
  if (!row.remember_me) throw new Error('session was not persistent');

  refreshTokens.revokeById(row.id);

  return { userId: decoded.sub, rememberMe: !!row.remember_me };
}

export function revokeRefreshToken(token: string) {
  refreshTokens.revokeByHash(hashToken(token));
}

export function revokeAllUserTokens(userId: number) {
  refreshTokens.revokeAllForUser(userId);
}
