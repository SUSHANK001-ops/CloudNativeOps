import express, { type CookieOptions, type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES, USER_ROLES, type AuthResponse, type SessionDto, type UserDto } from '@taskflow/shared-types';
import { AppError, validationError, type Logger } from '@taskflow/shared-utils';
import { prisma, Prisma, type User } from './db';
import { REFRESH_COOKIE, type Env } from './config';
import { DUMMY_HASH, hashPassword, passwordSchema, verifyPassword } from './passwords';
import { TokenService, type IssuedTokens } from './tokens';
import { authenticate, requireRole } from './authenticate';
import type { AuthMetrics } from './metrics';

const emailSchema = z.string().trim().toLowerCase().email().max(254);

const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(80),
});
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(72) });
const updateProfileSchema = z.object({ displayName: z.string().trim().min(1).max(80) });
const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(72), newPassword: passwordSchema });
const roleSchema = z.object({ role: z.enum(USER_ROLES) });
const listUsersSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw validationError(result.error);
  return result.data;
}

/** The only shape in which a user leaves this service. Never includes the hash. */
export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  };
}

export function createRoutes(deps: { env: Env; logger: Logger; metrics: AuthMetrics }): Router {
  const { env, logger, metrics } = deps;
  const tokens = new TokenService(env, logger);
  const router = express.Router();
  const requireAuth = authenticate(env.JWT_ACCESS_SECRET);

  const cookieOptions = (expires?: Date): CookieOptions => ({
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'strict',
    path: env.COOKIE_PATH,
    ...(expires ? { expires } : {}),
  });

  const sendAuth = (res: Response, status: number, user: User, issued: IssuedTokens) => {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, cookieOptions(issued.refreshTokenExpiresAt));
    res.setHeader('Cache-Control', 'no-store');
    const body: AuthResponse = {
      user: toUserDto(user),
      accessToken: issued.accessToken,
      accessTokenExpiresAt: issued.accessTokenExpiresAt.toISOString(),
    };
    res.status(status).json(body);
  };

  const refreshCookie = (req: Request): string | undefined => {
    const value = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : undefined;
  };

  // ---------------------------------------------------------------- auth
  router.post('/v1/auth/register', async (req, res) => {
    const input = parse(registerSchema, req.body);
    const passwordHash = await hashPassword(input.password, env.BCRYPT_COST);
    let user: User;
    try {
      user = await prisma.user.create({ data: { email: input.email, displayName: input.displayName, passwordHash, lastLoginAt: new Date() } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw AppError.conflict('An account with this email already exists', ERROR_CODES.EMAIL_TAKEN);
      }
      throw err;
    }
    metrics.authEvents.inc({ event: 'register', outcome: 'success' });
    logger.info({ userId: user.id }, 'User registered');
    sendAuth(res, 201, user, await tokens.issueForLogin(user, req.header('user-agent')));
  });

  router.post('/v1/auth/login', async (req, res) => {
    const input = parse(loginSchema, req.body);
    const user = await prisma.user.findUnique({ where: { email: input.email } });
    const valid = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !valid) {
      metrics.authEvents.inc({ event: 'login', outcome: 'failure' });
      throw new AppError(401, ERROR_CODES.INVALID_CREDENTIALS, 'Email or password is incorrect');
    }
    const updated = await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    metrics.authEvents.inc({ event: 'login', outcome: 'success' });
    sendAuth(res, 200, updated, await tokens.issueForLogin(updated, req.header('user-agent')));
  });

  router.post('/v1/auth/refresh', async (req, res) => {
    const presented = refreshCookie(req);
    if (!presented) {
      metrics.authEvents.inc({ event: 'refresh', outcome: 'failure' });
      throw AppError.unauthenticated('Refresh token missing', ERROR_CODES.REFRESH_TOKEN_INVALID);
    }
    try {
      const { user, tokens: issued } = await tokens.rotate(presented, req.header('user-agent'));
      metrics.authEvents.inc({ event: 'refresh', outcome: 'success' });
      sendAuth(res, 200, user, issued);
    } catch (err) {
      metrics.authEvents.inc({ event: 'refresh', outcome: 'failure' });
      res.clearCookie(REFRESH_COOKIE, cookieOptions());
      throw err;
    }
  });

  router.post('/v1/auth/logout', async (req, res) => {
    const presented = refreshCookie(req);
    if (presented) await tokens.revokeByToken(presented);
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
    metrics.authEvents.inc({ event: 'logout', outcome: 'success' });
    res.status(204).end();
  });

  router.post('/v1/auth/logout-all', requireAuth, async (req, res) => {
    const revoked = await tokens.revokeAllForUser(req.auth!.sub, 'logout_all');
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
    logger.info({ userId: req.auth!.sub, revoked }, 'All sessions revoked');
    res.status(204).end();
  });

  router.get('/v1/auth/sessions', requireAuth, async (req, res) => {
    const userId = req.auth!.sub;
    const active = await prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const familyIds = active.map((t) => t.familyId);
    const starts = await prisma.refreshToken.groupBy({
      by: ['familyId'],
      where: { familyId: { in: familyIds } },
      _min: { createdAt: true },
    });
    const startByFamily = new Map(starts.map((s) => [s.familyId, s._min.createdAt]));
    const currentFamily = await tokens.familyOf(refreshCookie(req));
    const sessions: SessionDto[] = active.map((t) => ({
      familyId: t.familyId,
      createdAt: (startByFamily.get(t.familyId) ?? t.createdAt).toISOString(),
      lastUsedAt: t.createdAt.toISOString(),
      expiresAt: t.expiresAt.toISOString(),
      userAgent: t.userAgent,
      current: t.familyId === currentFamily,
    }));
    res.json({ data: sessions });
  });

  // ---------------------------------------------------------------- users
  router.get('/v1/users/me', requireAuth, async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.auth!.sub } });
    if (!user) throw AppError.unauthenticated('User no longer exists');
    res.json(toUserDto(user));
  });

  router.patch('/v1/users/me', requireAuth, async (req, res) => {
    const input = parse(updateProfileSchema, req.body);
    const user = await prisma.user.update({ where: { id: req.auth!.sub }, data: { displayName: input.displayName } });
    res.json(toUserDto(user));
  });

  router.post('/v1/users/me/password', requireAuth, async (req, res) => {
    const input = parse(changePasswordSchema, req.body);
    const user = await prisma.user.findUnique({ where: { id: req.auth!.sub } });
    if (!user) throw AppError.unauthenticated('User no longer exists');
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
      throw new AppError(400, ERROR_CODES.INVALID_CREDENTIALS, 'Current password is incorrect');
    }
    const passwordHash = await hashPassword(input.newPassword, env.BCRYPT_COST);
    const updated = await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    await tokens.revokeAllForUser(user.id, 'password_changed');
    logger.info({ userId: user.id }, 'Password changed; existing sessions revoked');
    sendAuth(res, 200, updated, await tokens.issueForLogin(updated, req.header('user-agent')));
  });

  router.get('/v1/users', requireAuth, requireRole('ADMIN'), async (req, res) => {
    const query = parse(listUsersSchema, req.query);
    const [total, users] = await Promise.all([
      prisma.user.count(),
      prisma.user.findMany({ orderBy: { createdAt: 'desc' }, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ]);
    res.json({
      data: users.map(toUserDto),
      pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
    });
  });

  router.patch('/v1/users/:id/role', requireAuth, requireRole('ADMIN'), async (req, res) => {
    const id = parse(z.string().uuid(), req.params.id);
    const input = parse(roleSchema, req.body);
    if (id === req.auth!.sub) throw AppError.badRequest('Administrators cannot change their own role');
    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('User not found');
    const user = await prisma.user.update({ where: { id }, data: { role: input.role } });
    // Revoke sessions so that the new role is reflected at the next login.
    await tokens.revokeAllForUser(id, 'role_changed');
    logger.info({ actorId: req.auth!.sub, userId: id, role: input.role }, 'User role changed');
    res.json(toUserDto(user));
  });

  return router;
}

export { TokenService };
