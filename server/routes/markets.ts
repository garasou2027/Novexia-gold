import express, { type Request, type Response, type Router } from 'express';
import type { ServerConfig } from '../config.ts';
import { MARKET_TIMEFRAMES, type MarketTimeframe } from '../../src/markets/types.ts';
import { MultiMarketRegistry } from '../markets/registry.ts';

function parseTimeframe(raw: unknown): MarketTimeframe | null {
  if (typeof raw !== 'string') return 'H1';
  const upper = raw.trim().toUpperCase();
  if (MARKET_TIMEFRAMES.includes(upper as MarketTimeframe)) {
    return upper as MarketTimeframe;
  }
  return null;
}

export function createMarketsRouter(config: ServerConfig): Router {
  const router = express.Router();
  const registry = new MultiMarketRegistry(config);

  router.get('/catalog', async (req: Request, res: Response) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const catalog = await registry.getCatalog(force);
      res.json(catalog);
    } catch (err) {
      res.status(502).json({
        error: 'MARKET_CATALOG_ERROR',
        message: err instanceof Error ? err.message : 'Impossible de charger le catalogue multi-marchés.',
      });
    }
  });

  router.get('/health', async (req: Request, res: Response) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const health = await registry.getHealth(force);
      res.json(health);
    } catch (err) {
      res.status(502).json({
        error: 'MARKET_HEALTH_ERROR',
        message: err instanceof Error ? err.message : 'Erreur de vérification des fournisseurs.',
      });
    }
  });

  router.get('/candles', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const tf = parseTimeframe(req.query.tf);
    if (!symbol.trim()) {
      res.status(400).json({ error: 'MISSING_SYMBOL', message: 'Paramètre symbol requis.' });
      return;
    }
    if (!tf) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Unité de temps invalide. Valeurs acceptées : ${MARKET_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    try {
      const payload = await registry.getCandles(symbol, tf);
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error: 'CANDLES_UNAVAILABLE',
        message: err instanceof Error ? err.message : 'Données historiques indisponibles.',
      });
    }
  });

  router.get('/analyze', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const tf = parseTimeframe(req.query.tf);
    if (!symbol.trim()) {
      res.status(400).json({ error: 'MISSING_SYMBOL', message: 'Paramètre symbol requis.' });
      return;
    }
    if (!tf) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Unité de temps invalide. Valeurs acceptées : ${MARKET_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    const result = await registry.analyze(symbol, tf);
    res.status(result.status === 'PROVIDER_ERROR' ? 502 : 200).json(result);
  });

  return router;
}
