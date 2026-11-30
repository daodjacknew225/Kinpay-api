import { ERROR_MESSAGES } from '../domain';
import type { ErrorCode } from '../domain';

/** Erreur métier convertie en réponse { error: { code, message } } par le gestionnaire d'erreurs. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message?: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = 'AppError';
  }

  static badRequest(
    code: ErrorCode = 'VALIDATION_ERROR',
    message?: string,
    fields?: Record<string, string>,
  ) {
    return new AppError(400, code, message, fields);
  }
  static unauthorized(code: ErrorCode = 'UNAUTHENTICATED') {
    return new AppError(401, code);
  }
  static forbidden(code: ErrorCode = 'FORBIDDEN') {
    return new AppError(403, code);
  }
  static notFound(code: ErrorCode = 'NOT_FOUND') {
    return new AppError(404, code);
  }
  static conflict(code: ErrorCode = 'CONFLICT') {
    return new AppError(409, code);
  }
}
