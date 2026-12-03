import { Prisma, PrismaClient } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

let client: PrismaClient | undefined;

/**
 * Transactions en READ COMMITTED : MariaDB 11.8 refuse par défaut, en REPEATABLE READ, une écriture
 * qui dépend d'une ligne modifiée par une autre connexion depuis le début de la transaction
 * (innodb_snapshot_isolation, erreur 1020 « Record has changed since last read »). L'unicité et
 * les règles d'intégrité restent garanties par les contraintes de la base.
 */
export function prisma(): PrismaClient {
  client ??= new PrismaClient({
    transactionOptions: { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  });
  return client;
}

export async function disconnectPrisma(): Promise<void> {
  if (client) {
    await client.$disconnect();
    client = undefined;
  }
}
