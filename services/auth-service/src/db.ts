import { PrismaClient } from '../generated/prisma';

/**
 * One client per process. Prisma maintains a connection pool whose size is set
 * with the `connection_limit` parameter in DATABASE_URL.
 */
export const prisma = new PrismaClient({
  log: [{ emit: 'event', level: 'warn' }, { emit: 'event', level: 'error' }],
});

export async function checkDatabase(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}

export * from '../generated/prisma';
