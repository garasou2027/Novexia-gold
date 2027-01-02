import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServerConfig } from './server/config.ts';
import { logger } from './server/logger.ts';
import {
  apiErrorHandler,
  apiNotFoundHandler,
  createCorsMiddleware,
  createHealthHandler,
} from './server/middleware/networkSafety.ts';
import { createBinanceRouter } from './server/routes/binance.ts';
import { createMarketsRouter } from './server/routes/markets.ts';
import { createQuantRouter } from './server/routes/quant.ts';
import { createUpdatesRouter } from './server/routes/updates.ts';
import { createWalletRouter } from './server/routes/wallet.ts';
import { createXauusdRouter } from './server/routes/xauusd.ts';
import { createBtcRecoveryRouter } from './server/routes/btcRecovery.ts';
import { createBtcMiningRouter } from './server/routes/btcMining.ts';
import { createBtcEarnRouter } from './server/routes/btcEarn.ts';
import { createSolanaRouter } from './server/routes/solana.ts';
import { createMusicRouter } from './server/routes/music.ts';
import { createAutoTraderRouter } from './server/routes/autoTrader.ts';
import { createImportedModulesRouter } from './server/routes/importedModules.ts';
import { createMiniWalletRouter } from './server/routes/miniWallet.ts';
import { createWorkspaceRouter } from './server/routes/workspace.ts';
import { createSaasRouter } from './server/saas/routes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const config = loadServerConfig();
const startedAtMs = Date.now();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(createCorsMiddleware());
app.use(express.json({ limit: '64kb' }));

app.get('/api/health', createHealthHandler(startedAtMs));
app.use('/api/saas', createSaasRouter());
const { router: xauusdRouter, registry, dispose } = createXauusdRouter();
app.use('/api/xauusd', xauusdRouter);
const { router: quantRouter } = createQuantRouter(registry);
app.use('/api/quant', quantRouter);
const { router: binanceRouter, dispose: disposeBinance } = createBinanceRouter();
app.use('/api/binance', binanceRouter);
const { router: walletRouter } = createWalletRouter();
app.use('/api/wallet', walletRouter);
app.use('/api/btc-recovery', createBtcRecoveryRouter());
app.use('/api/btc-mining', createBtcMiningRouter());
app.use('/api/btc-earn', createBtcEarnRouter());
app.use('/api/solana', createSolanaRouter());
app.use('/api/music', createMusicRouter());
app.use('/api/auto-trader', createAutoTraderRouter(registry));
app.use('/api/imported-modules', createImportedModulesRouter());
app.use('/api/mini-wallet', createMiniWalletRouter());
app.use('/api/workspace', createWorkspaceRouter());
app.use('/api/updates', createUpdatesRouter());
app.use('/api/markets', createMarketsRouter(config, registry));
app.use('/api', apiNotFoundHandler);
app.use(apiErrorHandler);

const distDir = path.resolve(__dirname, 'dist');
app.use(express.static(distDir));
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const server = app.listen(config.port, '0.0.0.0', () => {
  logger.info(
    'server',
    `NOVEXIA XAUUSD PRO AI server listening on http://0.0.0.0:${config.port}`,
  );
  console.log(`NOVEXIA XAUUSD PRO AI listening on http://0.0.0.0:${config.port}`);
});

const shutdown = () => {
  dispose();
  disposeBinance();
  server.close(() => process.exit(0));
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
