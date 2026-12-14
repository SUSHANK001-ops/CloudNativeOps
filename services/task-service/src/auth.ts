import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { INTERNAL_TOKEN_HEADER, type AccessTokenClaims } from '@taskflow/shared-types';
import { AppError, extractBearer, verifyAccessToken } from '@taskflow/shared-utils';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AccessTokenClaims;
  }
}

/** Verifies the user's JWT again behind the gateway (defence in depth). */
export function authenticate(secret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractBearer(req.header('authorization'));
    if (!token) return next(AppError.unauthenticated());
    req.auth = verifyAccessToken(token, secret);
    next();
  };
}

/** Guards /internal routes, which only worker-service may call. */
export function requireInternalToken(expected: string) {
  const expectedBuf = Buffer.from(expected);
  return (req: Request, _res: Response, next: NextFunction): void => {
    const provided = Buffer.from(req.header(INTERNAL_TOKEN_HEADER) ?? '');
    if (provided.length !== expectedBuf.length || !timingSafeEqual(provided, expectedBuf)) {
      return next(AppError.unauthenticated('Invalid internal service token'));
    }
    next();
  };
}
