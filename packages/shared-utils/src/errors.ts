import { ERROR_CODES, type ErrorCode } from '@taskflow/shared-types';
import type { ZodError } from 'zod';

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode | string;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(status: number, code: ErrorCode | string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = status < 500;
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(400, ERROR_CODES.VALIDATION_FAILED, message, details);
  }
  static unauthenticated(message = 'Authentication required', code: ErrorCode = ERROR_CODES.UNAUTHENTICATED): AppError {
    return new AppError(401, code, message);
  }
  static forbidden(message = 'You do not have permission to perform this action'): AppError {
    return new AppError(403, ERROR_CODES.FORBIDDEN, message);
  }
  static notFound(message = 'Resource not found'): AppError {
    return new AppError(404, ERROR_CODES.NOT_FOUND, message);
  }
  static conflict(message: string, code: ErrorCode = ERROR_CODES.CONFLICT, details?: unknown): AppError {
    return new AppError(409, code, message, details);
  }
}

export function zodIssues(error: ZodError): Array<{ path: string; message: string }> {
  return error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}

export function validationError(error: ZodError, message = 'Request validation failed'): AppError {
  return new AppError(400, ERROR_CODES.VALIDATION_FAILED, message, zodIssues(error));
}
