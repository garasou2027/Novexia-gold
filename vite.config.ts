import express from 'express';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { createXauusdRouter } from './server/routes/xauusd.ts';
import { createSaasRouter } from './server/saas/routes.ts';

function xauusdApiPlugin(): Plugin {
  const createApiApp = () => {
    const apiApp = express();
    apiApp.disable('x-powered-by');
    apiApp.set('trust proxy', true);
    apiApp.use(express.json({ limit: '64kb' }));
    apiApp.use('/api/saas', createSaasRouter());
    const { router, dispose } = createXauusdRouter();
    apiApp.use('/api/xauusd', router);
    return { apiApp, dispose };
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
