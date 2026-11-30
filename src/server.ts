import { createApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';
import { disconnectPrisma } from './lib/prisma';

const port = env().API_PORT;
const server = createApp().listen(port, () => {
  logger.info(`API KinPay démarrée sur le port ${port}`);
});

async function shutdown(signal: string): Promise<void> {
  logger.info(`${signal} reçu, arrêt en cours…`);
  server.close();
  await disconnectPrisma();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
