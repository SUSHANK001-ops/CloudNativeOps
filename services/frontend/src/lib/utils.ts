import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge must know the custom font-size tokens; otherwise it treats
 * `text-metric` and `text-fg` as the same (colour) group and drops one.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['2xs', 'md', 'title', 'metric'],
      color: ['bg', 'sidebar', 'surface', 'elevated', 'border', 'border-strong', 'fg', 'fg-2', 'fg-3', 'accent', 'accent-fg', 'accent-soft', 'success', 'warning', 'error', 'success-soft', 'warning-soft', 'error-soft'],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * crypto.randomUUID exists only in a secure context (HTTPS or localhost). The
 * app is often served over plain HTTP by IP, where it is undefined, so fall
 * back to getRandomValues (also crypto, so still cryptographically random) and
 * finally to Math.random. The value is only an idempotency key, not a secret.
 */
export function randomId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  if (c?.getRandomValues) {
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6]! & 0x0f) | 0x40;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0'));
    return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

export function newIdempotencyKey(): string {
  return `ui-${randomId()}`;
}
