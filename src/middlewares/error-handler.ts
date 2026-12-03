import { Prisma } from '@prisma/client';
import { ERROR_MESSAGES } from '../domain';
import type { ApiErrorBody } from '../domain';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/app-error';
import { logger } from '../lib/logger';

export const notFoundHandler: RequestHandler = (_req, res) => {
  const body: ApiErrorBody = {
    error: { code: 'ROUTE_NOT_FOUND', message: ERROR_MESSAGES.ROUTE_NOT_FOUND },
  };
  res.status(404).json(body);
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    const body: ApiErrorBody = {
      error: { code: err.code, message: err.message, fields: err.fields },
    };
    res.status(err.status).json(body);
    return;
  }

  if (err instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of err.issues) {
      const path = issue.path.join('.') || '_';
      fields[path] ??= issue.message;
    }
    const first = err.issues[0]?.message;
    const body: ApiErrorBody = {
      error: {
        code: 'VALIDATION_ERROR',
        message: first ?? ERROR_MESSAGES.VALIDATION_ERROR,
        fields,
      },
    };
    res.status(400).json(body);
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json({
        error: { code: 'CONFLICT', message: ERROR_MESSAGES.CONFLICT },
      } satisfies ApiErrorBody);
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: ERROR_MESSAGES.NOT_FOUND },
      } satisfies ApiErrorBody);
      return;
    }
  }

  // Corps de requête trop volumineux (limite d'express.json ou d'express.raw)
  if ((err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({
      error: { code: 'PAYLOAD_TOO_LARGE', message: ERROR_MESSAGES.PAYLOAD_TOO_LARGE },
    } satisfies ApiErrorBody);
    return;
  }

  // JSON mal formé envoyé par le client
  if (err instanceof SyntaxError && 'status' in err && (err as { status: number }).status === 400) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: ERROR_MESSAGES.VALIDATION_ERROR },
    } satisfies ApiErrorBody);
    return;
  }

  logger.error(
    {
      err: {
        name: (err as Error).name,
        message: (err as Error).message,
        stack: (err as Error).stack,
      },
    },
    'Erreur non gérée',
  );
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: ERROR_MESSAGES.INTERNAL_ERROR },
  } satisfies ApiErrorBody);
};
