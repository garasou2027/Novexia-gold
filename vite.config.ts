import express from 'express';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import {
  apiErrorHandler,
  apiNotFoundHandler,
  createCorsMiddleware,
  createHealthHandler,
} from './server/middleware/networkSafety.ts';
import { loadServerConfig } from './server/config.ts';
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
import { createMiniWalletRouter } from './server/routes/miniWallet.ts';
import { createWorkspaceRouter } from './server/routes/workspace.ts';
import { createSaasRouter } from './server/saas/routes.ts';

function xauusdApiPlugin(): Plugin {
  const startedAtMs = Date.now();
  const createApiApp = () => {
    const apiApp = express();
    apiApp.disable('x-powered-by');
    apiApp.set('trust proxy', true);
    apiApp.use(createCorsMiddleware());
    apiApp.use(express.json({ limit: '64kb' }));
    apiApp.get('/api/health', createHealthHandler(startedAtMs));
    apiApp.use('/api/saas', createSaasRouter());
    const { router, registry, dispose } = createXauusdRouter();
    apiApp.use('/api/xauusd', router);
    const { router: quantRouter } = createQuantRouter(registry);
    apiApp.use('/api/quant', quantRouter);
    const { router: binanceRouter, dispose: disposeBinance } = createBinanceRouter();
    apiApp.use('/api/binance', binanceRouter);
    const { router: walletRouter } = createWalletRouter();
    apiApp.use('/api/wallet', walletRouter);
    apiApp.use('/api/btc-recovery', createBtcRecoveryRouter());
    apiApp.use('/api/btc-mining', createBtcMiningRouter());
    apiApp.use('/api/btc-earn', createBtcEarnRouter());
    apiApp.use('/api/solana', createSolanaRouter());
    apiApp.use('/api/music', createMusicRouter());
    apiApp.use('/api/auto-trader', createAutoTraderRouter(registry));
    apiApp.use('/api/mini-wallet', createMiniWalletRouter());
    apiApp.use('/api/workspace', createWorkspaceRouter());
    apiApp.use('/api/updates', createUpdatesRouter());
    apiApp.use('/api/markets', createMarketsRouter(loadServerConfig(), registry));
    apiApp.use('/api', apiNotFoundHandler);
    apiApp.use(apiErrorHandler);
    return {
      apiApp,
      dispose: () => {
        dispose();
        disposeBinance();
      },
    };
  };

  return {
    name: 'novexia-xauusd-api',
    configureServer(server) {
      const { apiApp, dispose } = createApiApp();
      server.middlewares.use(apiApp);
      server.httpServer?.once('close', dispose);
    },
    configurePreviewServer(server) {
      const { apiApp, dispose } = createApiApp();
      server.middlewares.use(apiApp);
      server.httpServer?.once('close', dispose);
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), xauusdApiPlugin()],
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
});
