import type { Logger } from '@taskflow/shared-utils';
import { prisma } from './db';
import { hashPassword, passwordSchema } from './passwords';
import type { Env } from './config';

/**
 * Creates the initial administrator when BOOTSTRAP_ADMIN_EMAIL and
 * BOOTSTRAP_ADMIN_PASSWORD are set and the account does not exist yet.
 * An existing account is never modified.
 */
export async function bootstrapAdmin(env: Env, logger: Logger): Promise<void> {
  const email = env.BOOTSTRAP_ADMIN_EMAIL?.toLowerCase();
  const password = env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (!passwordSchema.safeParse(password).success) {
    logger.warn('BOOTSTRAP_ADMIN_PASSWORD does not meet the password policy; admin bootstrap skipped');
    return;
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return;
  const passwordHash = await hashPassword(password, env.BCRYPT_COST);
  try {
    await prisma.user.create({ data: { email, displayName: 'Administrator', passwordHash, role: 'ADMIN' } });
    logger.info('Bootstrap administrator account created');
  } catch {
    // Another replica created it concurrently.
  }
}
