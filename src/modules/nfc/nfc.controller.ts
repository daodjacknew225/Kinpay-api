import {
  changeNfcUidSchema,
  listNfcChipsQuerySchema,
  listNfcTransactionsQuerySchema,
  nfcChipStatusSchema,
  registerNfcChipSchema,
  replaceNfcChipSchema,
  updateNfcChipSchema,
} from '../../domain';
import type { Request, Response } from 'express';
import { param, parse, requestContext } from '../../lib/request';
import * as service from './nfc.service';

export async function listChips(req: Request, res: Response): Promise<void> {
  res.json(await service.listChips(parse(listNfcChipsQuerySchema, req.query)));
}

export async function getChip(req: Request, res: Response): Promise<void> {
  res.json(await service.getChip(param(req, 'id')));
}

export async function registerChip(req: Request, res: Response): Promise<void> {
  const input = parse(registerNfcChipSchema, req.body);
  res.status(201).json(await service.registerChip(input, requestContext(req)));
}

export async function updateChip(req: Request, res: Response): Promise<void> {
  await service.updateChip(
    param(req, 'id'),
    parse(updateNfcChipSchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

export async function changeUid(req: Request, res: Response): Promise<void> {
  await service.changeUid(
    param(req, 'id'),
    parse(changeNfcUidSchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

export async function replaceChip(req: Request, res: Response): Promise<void> {
  const input = parse(replaceNfcChipSchema, req.body);
  res.status(201).json(await service.replaceChip(param(req, 'id'), input, requestContext(req)));
}

export async function changeStatus(req: Request, res: Response): Promise<void> {
  await service.changeStatus(
    param(req, 'id'),
    parse(nfcChipStatusSchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

export async function listTransactions(req: Request, res: Response): Promise<void> {
  res.json(await service.listTransactions(parse(listNfcTransactionsQuerySchema, req.query)));
}
