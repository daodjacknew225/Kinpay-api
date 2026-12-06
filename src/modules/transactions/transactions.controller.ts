import {
  adjustmentSchema,
  agentFundingSchema,
  listTransactionsQuerySchema,
  reversalSchema,
} from '../../domain';
import type { Request, Response } from 'express';
import { param, parse, requestContext } from '../../lib/request';
import * as service from './transactions.service';

export async function list(req: Request, res: Response): Promise<void> {
  res.json(await service.listTransactions(parse(listTransactionsQuerySchema, req.query)));
}

export async function detail(req: Request, res: Response): Promise<void> {
  res.json(await service.getTransaction(param(req, 'id')));
}

export async function ledgerCheck(_req: Request, res: Response): Promise<void> {
  res.json(await service.ledgerCheck());
}

export async function accountWallets(req: Request, res: Response): Promise<void> {
  res.json(await service.accountWallets(param(req, 'id')));
}

export async function fundAgent(req: Request, res: Response): Promise<void> {
  const input = parse(agentFundingSchema, req.body);
  res.status(201).json(await service.fundAgent(input, requestContext(req)));
}

export async function adjust(req: Request, res: Response): Promise<void> {
  const input = parse(adjustmentSchema, req.body);
  res.status(201).json(await service.adjust(input, requestContext(req)));
}

export async function reverse(req: Request, res: Response): Promise<void> {
  const input = parse(reversalSchema, req.body);
  res.status(201).json(await service.reverse(param(req, 'id'), input, requestContext(req)));
}
