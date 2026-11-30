import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

let client: PrismaClient | undefined;

export function prisma(): PrismaClient {
  client ??= new PrismaClient();
  return client;
}

export async function disconnectPrisma(): Promise<void> {
  if (client) {
    await client.$disconnect();
    client = undefined;
  }
}
