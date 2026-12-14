import bcrypt from 'bcryptjs';
import { z } from 'zod';

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(72, 'Password must be at most 72 characters')
  .refine((v) => /[a-z]/i.test(v) && /\d/.test(v), 'Password must contain at least one letter and one digit');

export function hashPassword(password: string, cost: number): Promise<string> {
  return bcrypt.hash(password, cost);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * A valid hash compared against when the user does not exist, so that login
 * timing does not reveal whether an email is registered.
 */
export const DUMMY_HASH = bcrypt.hashSync('timing-equalisation-only', 10);
