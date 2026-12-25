"""NOVEXIA GOLD IA — Quant Intelligence Engine V2.0 (Isolated Python Package).

Exclusive instrument: XAUUSD.
Strict guarantees:
- Zero modifications to the existing Node.js signal engine, auth, frontend, or deployment.
- Zero fabricated Bid/Ask prices, synthetic spreads, or fake historical candles.
- Canonical UTC timestamps everywhere.
- Resumable monthly Dukascopy ingestion with SHA-256 verification and SQLite WAL manifest.
"""

__version__ = "2.0.0"
INSTRUMENT = "XAUUSD"
