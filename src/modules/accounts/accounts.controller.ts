import {
  accountActionCommentSchema,
  blockAccountSchema,
  createAccountSchema,
  createNoteSchema,
  listAccountsQuerySchema,
} from '../../domain';
import type { Request, Response } from 'express';
import { currentAdmin, param, parse, requestContext } from '../../lib/request';
import { issueActivationCode } from '../space/space-auth.service';
import * as service from './accounts.service';

export async function list(req: Request, res: Response): Promise<void> {
  res.json(
    await service.listAccounts(parse(listAccountsQuerySchema, req.query), currentAdmin(req)),
  );
}

/** GET /api/admin/accounts/export.csv — mêmes filtres que la liste. */
export async function exportCsv(req: Request, res: Response): Promise<void> {
  const { page: _page, pageSize: _size, ...filter } = parse(listAccountsQuerySchema, req.query);
  const { filename, csv } = await service.exportAccountsCsv(filter, requestContext(req));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
}

export async function create(req: Request, res: Response): Promise<void> {
  const input = parse(createAccountSchema, req.body);
  res.status(201).json(await service.createAccount(input, currentAdmin(req), requestContext(req)));
}

export async function detail(req: Request, res: Response): Promise<void> {
  res.json(await service.getAccount(param(req, 'id'), currentAdmin(req)));
}

export async function block(req: Request, res: Response): Promise<void> {
  await service.blockAccount(
    param(req, 'id'),
    parse(blockAccountSchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

export async function unblock(req: Request, res: Response): Promise<void> {
  await service.unblockAccount(
    param(req, 'id'),
    parse(accountActionCommentSchema, req.body ?? {}),
    requestContext(req),
  );
  res.status(204).end();
}

export async function resetPin(req: Request, res: Response): Promise<void> {
  await service.resetPin(
    param(req, 'id'),
    parse(accountActionCommentSchema, req.body ?? {}),
    requestContext(req),
  );
  res.status(204).end();
}

/** PUT /admin/accounts/:id/photo — corps brut (image/jpeg, image/png ou image/webp). */
export async function uploadPhoto(req: Request, res: Response): Promise<void> {
  await service.setAccountPhoto(
    param(req, 'id'),
    req.get('content-type'),
    req.body,
    requestContext(req),
  );
  res.status(204).end();
}

export async function removePhoto(req: Request, res: Response): Promise<void> {
  await service.removeAccountPhoto(param(req, 'id'), requestContext(req));
  res.status(204).end();
}

export async function notes(req: Request, res: Response): Promise<void> {
  res.json(await service.listNotes(param(req, 'id')));
}

export async function addNote(req: Request, res: Response): Promise<void> {
  const input = parse(createNoteSchema, req.body);
  res
    .status(201)
    .json(await service.addNote(param(req, 'id'), input, currentAdmin(req), requestContext(req)));
}

/** POST /api/admin/accounts/:id/activation-code — le code n'est montré qu'une fois. */
export async function activationCode(req: Request, res: Response): Promise<void> {
  res.status(201).json(await issueActivationCode(param(req, 'id'), requestContext(req)));
}
