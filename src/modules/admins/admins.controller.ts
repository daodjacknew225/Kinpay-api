import { inviteAdminSchema, listAdminsQuerySchema, updateAdminSchema } from '../../domain';
import type { Request, Response } from 'express';
import { currentAdmin, param, parse, requestContext } from '../../lib/request';
import * as service from './admins.service';

export async function list(req: Request, res: Response): Promise<void> {
  const query = parse(listAdminsQuerySchema, req.query);
  res.json(await service.listAdmins(query));
}

export async function invite(req: Request, res: Response): Promise<void> {
  const input = parse(inviteAdminSchema, req.body);
  res.status(201).json(await service.inviteAdmin(input, currentAdmin(req), requestContext(req)));
}

export async function update(req: Request, res: Response): Promise<void> {
  const input = parse(updateAdminSchema, req.body);
  res.json(
    await service.updateAdmin(param(req, 'id'), input, currentAdmin(req), requestContext(req)),
  );
}

export async function resendInvite(req: Request, res: Response): Promise<void> {
  res.json(await service.resendInvite(param(req, 'id'), currentAdmin(req), requestContext(req)));
}

export async function cancelInvite(req: Request, res: Response): Promise<void> {
  await service.cancelInvite(param(req, 'id'), currentAdmin(req), requestContext(req));
  res.status(204).end();
}

export async function unlock(req: Request, res: Response): Promise<void> {
  res.json(await service.unlockAdmin(param(req, 'id'), currentAdmin(req), requestContext(req)));
}

export async function sendPasswordReset(req: Request, res: Response): Promise<void> {
  res.json(
    await service.sendPasswordReset(param(req, 'id'), currentAdmin(req), requestContext(req)),
  );
}
