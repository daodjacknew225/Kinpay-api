import type { Request, Response } from 'express';
import {
  cryptoChartQuerySchema,
  cryptoOffersSchema,
  cryptoQuoteQuerySchema,
  spaceCryptoDepositSchema,
  spaceCryptoWithdrawalSchema,
} from '../../domain';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { validWebhookSignature } from '../../lib/fondeka';
import type { FondekaPayment } from '../../lib/fondeka';
import { logger } from '../../lib/logger';
import { parse, requestContext } from '../../lib/request';
import { confirmPin } from '../space/transfers.service';
import * as service from './crypto.service';

function accountId(req: Request): string {
  if (!req.account) throw AppError.unauthorized();
  return req.account.id;
}

// ── Espace client : crypto money (D50) ─────────────────────────

export async function availability(_req: Request, res: Response): Promise<void> {
  res.json(await service.cryptoAvailability());
}

export async function quote(req: Request, res: Response): Promise<void> {
  res.json(await service.cryptoQuote(parse(cryptoQuoteQuerySchema, req.query)));
}

export async function prices(_req: Request, res: Response): Promise<void> {
  res.json(await service.cryptoPrices());
}

export async function chart(req: Request, res: Response): Promise<void> {
  res.json(await service.cryptoChart(parse(cryptoChartQuerySchema, req.query)));
}

export async function spaceDeposit(req: Request, res: Response): Promise<void> {
  const input = parse(spaceCryptoDepositSchema, req.body);
  res
    .status(201)
    .json(await service.spaceCryptoDeposit(accountId(req), input, requestContext(req)));
}

export async function spaceWithdrawal(req: Request, res: Response): Promise<void> {
  const { pin, ...input } = parse(spaceCryptoWithdrawalSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.status(201).json(await service.spaceCryptoWithdrawal(accountId(req), input, ctx));
}

// ── Console : paires proposées ─────────────────────────────────

export async function offers(_req: Request, res: Response): Promise<void> {
  res.json(await service.offersSettings());
}

/** PUT /admin/settings/crypto-offers/logos/:asset — corps brut (PNG, JPEG, WebP ou SVG). */
export async function uploadLogo(req: Request, res: Response): Promise<void> {
  res.json(
    await service.setCryptoLogo(
      String(req.params['asset'] ?? ''),
      req.get('content-type'),
      req.body,
      requestContext(req),
    ),
  );
}

export async function removeLogo(req: Request, res: Response): Promise<void> {
  res.json(await service.removeCryptoLogo(String(req.params['asset'] ?? ''), requestContext(req)));
}

export async function updateOffers(req: Request, res: Response): Promise<void> {
  res.json(await service.updateOffers(parse(cryptoOffersSchema, req.body), requestContext(req)));
}

// ── Notification de Fondeka ────────────────────────────────────

const EVENTS = new Set([
  'business_api.collection.completed',
  'business_api.collection.failed',
  'business_api.payout.completed',
  'business_api.payout.failed',
]);

/**
 * POST /api/webhooks/fondeka (corps brut). Une notification non signée, périmée ou d'un événement
 * non suivi reçoit 200 sans effet ; une notification signée est revérifiée auprès de Fondeka avant
 * toute écriture (la même notification peut arriver plusieurs fois).
 */
export async function fondekaWebhook(req: Request, res: Response): Promise<void> {
  const secret = env().FONDEKA_WEBHOOK_SECRET;
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const signed =
    !!secret &&
    validWebhookSignature(
      secret,
      req.header('x-fondeka-timestamp'),
      req.header('x-fondeka-signature'),
      raw,
    );
  if (!signed) {
    logger.warn({ event: req.header('x-fondeka-event-id') }, 'Notification Fondeka non signée');
    res.json({ received: true });
    return;
  }
  let event: { id?: unknown; type?: unknown; data?: FondekaPayment };
  try {
    event = JSON.parse(raw.toString('utf8')) as typeof event;
  } catch {
    res.json({ received: true });
    return;
  }
  const headerId = req.header('x-fondeka-event-id');
  if (
    typeof event.type === 'string' &&
    EVENTS.has(event.type) &&
    (!headerId || headerId === event.id) &&
    event.data?.fondekaReference
  ) {
    try {
      await service.onFondekaEvent(event.data);
    } catch (err) {
      // Fondeka renverra la notification ; la vérification périodique prend aussi le relais
      logger.error({ err, event: event.id }, 'Notification Fondeka non traitée');
    }
  }
  res.json({ received: true });
}
