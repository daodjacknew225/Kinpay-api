import {
  approveKycSchema,
  decideKycSchema,
  listKycQuerySchema,
  submitKycSchema,
} from '../../domain';
import type { Request, Response } from 'express';
import { param, parse, requestContext } from '../../lib/request';
import * as service from './kyc.service';

export async function list(req: Request, res: Response): Promise<void> {
  res.json(await service.listQueue(parse(listKycQuerySchema, req.query)));
}

export async function detail(req: Request, res: Response): Promise<void> {
  res.json(await service.getSubmission(param(req, 'id')));
}

export async function documentUrl(req: Request, res: Response): Promise<void> {
  res.json(await service.documentUrl(param(req, 'id'), param(req, 'docId')));
}

export async function approve(req: Request, res: Response): Promise<void> {
  await service.approve(param(req, 'id'), parse(approveKycSchema, req.body), requestContext(req));
  res.status(204).end();
}

export async function reject(req: Request, res: Response): Promise<void> {
  await service.reject(param(req, 'id'), parse(decideKycSchema, req.body), requestContext(req));
  res.status(204).end();
}

export async function requestInfo(req: Request, res: Response): Promise<void> {
  await service.requestInfo(
    param(req, 'id'),
    parse(decideKycSchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

/** POST /admin/accounts/:id/kyc — dépôt d'un dossier par l'équipe (D36). */
export async function submit(req: Request, res: Response): Promise<void> {
  const input = parse(submitKycSchema, req.body);
  res.status(201).json(await service.submit(param(req, 'id'), input, requestContext(req)));
}
