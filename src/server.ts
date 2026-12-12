import { createApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';
import { disconnectPrisma } from './lib/prisma';
import { startSweeper, stopSweeper } from './modules/mobile-money/mobile-money.service';
import { startRateUpdater, stopRateUpdater } from './modules/settings/rate-automation.service';

const port = env().API_PORT;
const server = createApp().listen(port, () => {
  logger.info(`API KinPay démarrée sur le port ${port}`);
});
// Suivi des opérations mobile money en attente chez le partenaire (D45)
startSweeper();
// Cours automatiques du dollar et des devises des pays du mobile money (D48)
startRateUpdater();

async function shutdown(signal: string): Promise<void> {
  logger.info(`${signal} reçu, arrêt en cours…`);
  stopSweeper();
  stopRateUpdater();
  server.close();
  await disconnectPrisma();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
