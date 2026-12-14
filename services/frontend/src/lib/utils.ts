import { v4 as uuidv4 } from "uuid";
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

export function newIdempotencyKey(): string {
  return `ui-${uuidv4()}`;
}
