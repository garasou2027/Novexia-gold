# NOVEXIA Quant Intelligence Engine V2.0 (Isolated Python Package)

Standalone historical data infrastructure and Gemini AI read-only contract for **XAUUSD ONLY**.
Does **not** modify the existing Node.js signal engine, auth, frontend, or deployment configuration.

## Layout
- `config.py` — UTC Hive partition paths (`year=YYYY/month=MM/timeframe=TF/`) & DST-aware XAUUSD closures.
- `schema.py` — Canonical `M1BidAskCandle`, `MonthlyAuditReport`, `YearlyAuditReport`, `QuantToGeminiPayloadV2`.
- `manifest.py` — SQLite WAL metadata manifest (`quant_meta.sqlite`) with SHA-256 checksums & resume state machine.
- `storage.py` — Atomic partition writer: **Parquet ZSTD** (`pyarrow`) when installed, honest `csv.gz` fallback otherwise.
- `ingest/dukascopy_bi5.py` — Official Dukascopy LZMA `.bi5` M1-candle & tick decoders (never synthesizes missing Bid/Ask!).
- `ingest/dukascopy_downloader.py` — Resumable monthly batch downloader (halts immediately on HTTP 429) + CSV drop-in importer.
- `ingest/validator.py` — OHLC, Bid/Ask parity, spread anomaly tagging, duplicate detection & DST-aware missing-candle classifier.
- `ingest/resample.py` — Deterministic UTC `M1 → M5/M15/M30/H1/H4/D1` resampler preserving real spreads.
- `analytics/stats.py` — Descriptive return, volatility, session, weekday & intraday minute stats (`pandas`/`numpy`/`scipy`/`sklearn`/`ta` ready).
- `contracts/quant_to_gemini_v2.py` & `quantToGeminiV2.schema.json` — Read-only contract & anti-hallucination grounding checker.
- `tests/test_quant_engine.py` — Automated `unittest` suite.

## Dedicated Worker Setup (never install into the Node web runtime)
```bash
python3 -m venv .venv-quant
source .venv-quant/bin/activate
pip install -r quant_engine/requirements.txt
python3 -m unittest discover -s quant_engine/tests -v
```

## Pilot Run (Q1 2024 ONLY — `2024-01` → `2024-03`)
```bash
python3 -m quant_engine.cli pilot
python3 -m quant_engine.cli status
```

## Offline CSV Fallback (if cloud IP is HTTP 429 throttled by Dukascopy)
```bash
python3 -m quant_engine.cli import-csv --csv ./XAUUSD_2024_01.csv --year 2024 --month 1 --source dukascopy_csv
```

## Storage & Cost Estimate (XAUUSD 2016–2025, ~3.56M M1 bars)
- **Parquet ZSTD (M1 Bid/Ask + M5..D1 + SQLite manifest + JSON audits):** **~160–270 MB total**
- **Optional raw `.bi5` tick cache:** ~1.8–4.2 GB (not required in production)
- **Cloud Run local disk:** Ephemeral — **do NOT use as permanent archive.**
- **Free/Low-cost durable options:**
  1. Local machine / NAS backup (Free)
  2. Cloudflare R2 free tier (10 GB/mo free, $0 egress)
  3. Google Cloud Storage Standard (5 GB free tier in eligible US regions; ~$0.005/month for ~250 MB — requires billing approval)
