import type { Request, Response } from 'express';
import {
  adminCardActionSchema,
  cardPinSchema,
  cardQuoteQuerySchema,
  cardSettingsSchema,
  listCardsQuerySchema,
  resolveCardOperationSchema,
  spaceCardMoveSchema,
  spaceCardRequestSchema,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { logger } from '../../lib/logger';
import { parse, requestContext } from '../../lib/request';
import { confirmPin } from '../space/transfers.service';
import * as service from './cards.service';

function accountId(req: Request): string {
  if (!req.account) throw AppError.unauthorized();
  return req.account.id;
}

function param(req: Request, name: string): string {
  return String(req.params[name] ?? '');
}

// ── Espace client : cartes virtuelles (D51) ────────────────────

export async function list(req: Request, res: Response): Promise<void> {
  res.json(await service.spaceCards(accountId(req)));
}

export async function quote(req: Request, res: Response): Promise<void> {
  res.json(await service.cardQuote(accountId(req), parse(cardQuoteQuerySchema, req.query)));
}

export async function request(req: Request, res: Response): Promise<void> {
  const { pin, ...input } = parse(spaceCardRequestSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.status(201).json(await service.requestCard(accountId(req), input, { ...ctx, adminId: null }));
}

export async function fund(req: Request, res: Response): Promise<void> {
  const { pin, ...input } = parse(spaceCardMoveSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.status(201).json(
    await service.requestFunding(accountId(req), param(req, 'id'), input, {
      ...ctx,
      adminId: null,
    }),
  );
}

export async function unload(req: Request, res: Response): Promise<void> {
  const { pin, ...input } = parse(spaceCardMoveSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.status(201).json(
    await service.requestUnload(accountId(req), param(req, 'id'), input, {
      ...ctx,
      adminId: null,
    }),
  );
}

export async function freeze(req: Request, res: Response): Promise<void> {
  res.json(await service.spaceFreeze(accountId(req), param(req, 'id'), true, requestContext(req)));
}

/** Retirer une carte non créée de « Mes cartes » (sans PIN : rien ne change sur l'argent). */
export async function hide(req: Request, res: Response): Promise<void> {
  await service.spaceHide(accountId(req), param(req, 'id'), requestContext(req));
  res.status(204).end();
}

/** Dégeler : PIN exigé (la carte redevient utilisable). */
export async function unfreeze(req: Request, res: Response): Promise<void> {
  const { pin } = parse(cardPinSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.json(await service.spaceFreeze(accountId(req), param(req, 'id'), false, ctx));
}

/** Numéro complet et CVV : PIN exigé, jamais mis en cache. */
export async function reveal(req: Request, res: Response): Promise<void> {
  const { pin } = parse(cardPinSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.set('Cache-Control', 'no-store');
  res.json(await service.revealCard(accountId(req), param(req, 'id'), ctx));
}

export async function transactions(req: Request, res: Response): Promise<void> {
  res.json(await service.cardTransactions(accountId(req), param(req, 'id')));
}

export async function operation(req: Request, res: Response): Promise<void> {
  res.json(await service.spaceOperation(accountId(req), param(req, 'id')));
}

// ── Console ────────────────────────────────────────────────────

export async function adminList(req: Request, res: Response): Promise<void> {
  res.json(await service.listCards(parse(listCardsQuerySchema, req.query)));
}

export async function adminDetail(req: Request, res: Response): Promise<void> {
  res.json(await service.adminCardDetail(param(req, 'id')));
}

export async function adminTransactions(req: Request, res: Response): Promise<void> {
  res.json(await service.cardTransactions(null, param(req, 'id')));
}

export async function adminFreeze(req: Request, res: Response): Promise<void> {
  const input = parse(adminCardActionSchema, req.body);
  res.json(await service.adminFreeze(param(req, 'id'), true, input, requestContext(req)));
}

export async function adminUnfreeze(req: Request, res: Response): Promise<void> {
  const input = parse(adminCardActionSchema, req.body);
  res.json(await service.adminFreeze(param(req, 'id'), false, input, requestContext(req)));
}

export async function adminTerminate(req: Request, res: Response): Promise<void> {
  const input = parse(adminCardActionSchema, req.body);
  res.json(await service.adminTerminate(param(req, 'id'), input, requestContext(req)));
}

export async function resolve(req: Request, res: Response): Promise<void> {
  const input = parse(resolveCardOperationSchema, req.body);
  res.json(await service.resolveOperation(param(req, 'id'), input, requestContext(req)));
}

export async function settings(_req: Request, res: Response): Promise<void> {
  res.json(await service.cardSettings());
}

export async function updateSettings(req: Request, res: Response): Promise<void> {
  const input = parse(cardSettingsSchema, req.body);
  res.json(await service.updateCardSettings(input, requestContext(req)));
}

// ── Notification de ZiiroPay ───────────────────────────────────

/**
 * POST /api/webhooks/ziiropay. Notifications non signées : leur contenu ne sert qu'à savoir quelle
 * carte relire chez l'émetteur. Toujours 200 (ZiiroPay ne renvoie pas en boucle).
 */
export async function ziiroWebhook(req: Request, res: Response): Promise<void> {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  let event: unknown;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    res.json({ received: true });
    return;
  }
  if (typeof event === 'object' && event !== null && !Array.isArray(event)) {
    const e = event as Record<string, unknown>;
    logger.info({ event: e['event'] }, 'Notification ZiiroPay reçue');
    try {
      await service.onZiiroEvent(e);
    } catch (err) {
      logger.error({ err, event: e['event'] }, 'Notification ZiiroPay non traitée');
    }
  }
  res.json({ received: true });
}
