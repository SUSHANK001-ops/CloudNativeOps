import jwt from 'jsonwebtoken';
import { ERROR_CODES, USER_ROLES, type AccessTokenClaims } from '@taskflow/shared-types';
import { AppError } from './errors';

export const JWT_ISSUER = 'taskflow-auth';
export const JWT_AUDIENCE = 'taskflow-api';

export function signAccessToken(
  claims: Omit<AccessTokenClaims, 'type'>,
  secret: string,
  ttlSeconds: number,
): { token: string; expiresAt: Date } {
  const token = jwt.sign({ email: claims.email, role: claims.role, type: 'access' }, secret, {
    algorithm: 'HS256',
    subject: claims.sub,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: ttlSeconds,
  });
  return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
}

/** Verifies an access token. Algorithm, issuer and audience are pinned. */
export function verifyAccessToken(token: string, secret: string): AccessTokenClaims {
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (
      typeof payload !== 'object' ||
      payload.type !== 'access' ||
      typeof payload.sub !== 'string' ||
      !USER_ROLES.includes(payload.role)
    ) {
      throw AppError.unauthenticated('Invalid access token');
    }
    return { sub: payload.sub, email: String(payload.email), role: payload.role, type: 'access' };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err instanceof jwt.TokenExpiredError) {
      throw AppError.unauthenticated('Access token expired', ERROR_CODES.TOKEN_EXPIRED);
    }
    throw AppError.unauthenticated('Invalid access token');
  }
}

export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !value) return null;
  return value.trim();
}
