import type { NextFunction, Request, Response } from 'express';
import type { AccessTokenClaims, UserRole } from '@taskflow/shared-types';
import { AppError, extractBearer, verifyAccessToken } from '@taskflow/shared-utils';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AccessTokenClaims;
  }
}

export function authenticate(secret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractBearer(req.header('authorization'));
    if (!token) return next(AppError.unauthenticated());
    req.auth = verifyAccessToken(token, secret);
    next();
  };
}

export function requireRole(role: UserRole) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.auth?.role !== role) return next(AppError.forbidden());
    next();
  };
}
