import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ERROR_CODES } from '@taskflow/shared-types';
import { AppError, signAccessToken, type Logger } from '@taskflow/shared-utils';
import { prisma, type User } from './db';
import type { Env } from './config';

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export interface IssuedTokens {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  familyId: string;
}

export class TokenService {
  constructor(
    private readonly env: Env,
    private readonly logger: Logger,
  ) {}

  private issueAccess(user: Pick<User, 'id' | 'email' | 'role'>) {
    return signAccessToken({ sub: user.id, email: user.email, role: user.role }, this.env.JWT_ACCESS_SECRET, this.env.ACCESS_TOKEN_TTL_SECONDS);
  }

  private refreshExpiry(): Date {
    return new Date(Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
  }

  /** Starts a new token family (a new login session). */
  async issueForLogin(user: User, userAgent: string | undefined): Promise<IssuedTokens> {
    const refreshToken = randomBytes(48).toString('base64url');
    const familyId = randomUUID();
    const expiresAt = this.refreshExpiry();
    await prisma.refreshToken.create({
      data: { userId: user.id, familyId, tokenHash: hashToken(refreshToken), expiresAt, userAgent: userAgent?.slice(0, 256) ?? null },
    });
    const access = this.issueAccess(user);
    return { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken, refreshTokenExpiresAt: expiresAt, familyId };
  }

  /**
   * Rotates a refresh token. The presented token is revoked and replaced in a
   * single transaction guarded by `revokedAt IS NULL`, so two concurrent
   * refreshes with the same token cannot both succeed. Presenting a token that
   * was already rotated is treated as theft: the whole family is revoked.
   */
  async rotate(presented: string, userAgent: string | undefined): Promise<{ user: User; tokens: IssuedTokens }> {
    const tokenHash = hashToken(presented);
    const existing = await prisma.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!existing) {
      throw AppError.unauthenticated('Refresh token is invalid', ERROR_CODES.REFRESH_TOKEN_INVALID);
    }

    if (existing.revokedAt) {
      if (existing.revokedReason === 'rotated') {
        await this.revokeFamily(existing.familyId, 'reuse_detected');
        this.logger.warn({ userId: existing.userId, familyId: existing.familyId }, 'Refresh token reuse detected; session family revoked');
        throw AppError.unauthenticated('Refresh token was already used; all sessions in this family were revoked', ERROR_CODES.REFRESH_TOKEN_REUSED);
      }
      throw AppError.unauthenticated('Refresh token is revoked', ERROR_CODES.REFRESH_TOKEN_INVALID);
    }
    if (existing.expiresAt.getTime() <= Date.now()) {
      throw AppError.unauthenticated('Refresh token expired', ERROR_CODES.REFRESH_TOKEN_INVALID);
    }

    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = this.refreshExpiry();
    const newId = randomUUID();

    const rotated = await prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'rotated', replacedById: newId },
      });
      if (claimed.count !== 1) return false;
      await tx.refreshToken.create({
        data: {
          id: newId,
          userId: existing.userId,
          familyId: existing.familyId,
          tokenHash: hashToken(refreshToken),
          expiresAt,
          userAgent: userAgent?.slice(0, 256) ?? existing.userAgent,
        },
      });
      return true;
    });

    if (!rotated) {
      // Lost a race with a concurrent refresh using the same token: treat as reuse.
      await this.revokeFamily(existing.familyId, 'reuse_detected');
      throw AppError.unauthenticated('Refresh token was already used', ERROR_CODES.REFRESH_TOKEN_REUSED);
    }

    const access = this.issueAccess(existing.user);
    return {
      user: existing.user,
      tokens: { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken, refreshTokenExpiresAt: expiresAt, familyId: existing.familyId },
    };
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    await prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: reason } });
  }

  async revokeByToken(presented: string): Promise<void> {
    const existing = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(presented) } });
    if (existing) await this.revokeFamily(existing.familyId, 'logout');
  }

  async revokeAllForUser(userId: string, reason: string): Promise<number> {
    const result = await prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: reason } });
    return result.count;
  }

  async familyOf(presented: string | undefined): Promise<string | null> {
    if (!presented) return null;
    const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(presented) }, select: { familyId: true } });
    return row?.familyId ?? null;
  }

  /** Deletes tokens that expired more than a day ago. */
  async purgeExpired(): Promise<number> {
    const result = await prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 86_400_000) } } });
    return result.count;
  }
}
