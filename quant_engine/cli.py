"""CLI entry point for NOVEXIA Quant Engine V2.0 (Phase 1 historical ingestion & audit)."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from quant_engine.config import INSTRUMENT, PILOT_MONTHS, QuantEngineConfig
from quant_engine.ingest.dukascopy_downloader import import_csv_month, ingest_month_from_dukascopy
from quant_engine.ingest.ev_trading_labs import import_ev_dataset
from quant_engine.ingest.validator import aggregate_yearly_audit
from quant_engine.manifest import QuantManifestStore


def cmd_pilot(args: argparse.Namespace) -> int:
    cfg = QuantEngineConfig.from_env(Path(args.archive_dir) if args.archive_dir else None)
    manifest = QuantManifestStore(cfg.manifest_db_path)
    try:
        reports = []
        for year, month in PILOT_MONTHS:
            rep = ingest_month_from_dukascopy(cfg, manifest, year, month, build_all_timeframes=True)
            reports.append(rep)
            print(
                f"[{year:04d}-{month:02d}] status={rep.status} bars={rep.bar_count} "
                f"paired={rep.paired_bid_ask_count} spread_pct={rep.spread_available_pct}% "
                f"missing_min={rep.unexpected_missing_minutes}"
            )
            if rep.status == "RATE_LIMITED" and cfg.stop_on_rate_limit:
                # Mark remaining pilot months honestly as PENDING (not hammered).
                for ry, rm in PILOT_MONTHS:
                    if (ry, rm) > (year, month):
                        manifest.upsert_batch(
                            INSTRUMENT,
                            ry,
                            rm,
                            "PENDING",
                            source="dukascopy_bi5_m1",
                            last_error="Deferred because earlier pilot month hit HTTP 429 rate limit.",
                        )
                break

        yearly = aggregate_yearly_audit(2024, reports)
        pilot_summary = {
            "scope": "PILOT_2024_Q1",
            "instrument": INSTRUMENT,
            "months_requested": [f"{y:04d}-{m:02d}" for y, m in PILOT_MONTHS],
            "months_attempted": len(reports),
            "months_committed": sum(1 for r in reports if r.status == "COMMITTED"),
            "months_rate_limited": sum(1 for r in reports if r.status == "RATE_LIMITED"),
            "months_failed": sum(1 for r in reports if r.status == "FAILED"),
            "total_bars": sum(r.bar_count for r in reports),
            "total_paired_bid_ask": sum(r.paired_bid_ask_count for r in reports),
            "archive_root": str(cfg.archive_root),
            "manifest_db": str(cfg.manifest_db_path),
            "full_2016_2025_started": False,
            "generated_at_utc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "reports": [r.to_dict() for r in reports],
            "yearly_partial_2024": yearly.to_dict(),
        }
        out_path = cfg.audit_dir / "pilot_2024_q1_report.json"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(pilot_summary, indent=2), encoding="utf-8")
        manifest.save_audit("PILOT", INSTRUMENT, pilot_summary, year=2024, report_path=str(out_path))
        print(f"Pilot report written to: {out_path}")
        return 0
    finally:
        manifest.close()


def cmd_import_csv(args: argparse.Namespace) -> int:
    cfg = QuantEngineConfig.from_env(Path(args.archive_dir) if args.archive_dir else None)
    manifest = QuantManifestStore(cfg.manifest_db_path)
    try:
        rep = import_csv_month(
            cfg,
            manifest,
            Path(args.csv),
            args.year,
            args.month,
            source_label=args.source,
        )
        print(json.dumps(rep.to_dict(), indent=2))
        return 0
    finally:
        manifest.close()


def cmd_import_ev(args: argparse.Namespace) -> int:
    cfg = QuantEngineConfig.from_env(Path(args.archive_dir) if args.archive_dir else None)
    manifest = QuantManifestStore(cfg.manifest_db_path)
    try:
        months: list[tuple[int, int]] = []
        for token in args.months.split(","):
            t = token.strip()
            if not t:
                continue
            y_s, m_s = t.split("-", 1)
            months.append((int(y_s), int(m_s)))
        rep = import_ev_dataset(
            cfg,
            manifest,
            Path(args.file),
            allowed_months=tuple(months) if months else PILOT_MONTHS,
            expected_bars=args.expected_bars,
            expected_size_bytes=args.expected_size_bytes,
            expected_sha256=args.expected_sha256 or None,
            strict_reject_invalid_ohlc=not args.allow_skip_invalid,
        )
        print(json.dumps(rep, indent=2))
        return 0 if rep["status"] in ("COMMITTED", "EMPTY_PILOT_SLICE") else 2
    finally:
        manifest.close()


def cmd_status(args: argparse.Namespace) -> int:
    cfg = QuantEngineConfig.from_env(Path(args.archive_dir) if args.archive_dir else None)
    manifest = QuantManifestStore(cfg.manifest_db_path)
    try:
        batches = manifest.list_batches(INSTRUMENT, "M1")
        print(json.dumps({"archive_root": str(cfg.archive_root), "batches": batches}, indent=2))
        return 0
    finally:
        manifest.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="NOVEXIA Quant Engine V2.0 CLI (XAUUSD only)")
    parser.add_argument("--archive-dir", default="", help="Override NOVEXIA_QUANT_ARCHIVE_DIR")
    sub = parser.add_subparsers(dest="command", required=True)

    p_pilot = sub.add_parser("pilot", help="Run Q1 2024 pilot download ONLY (2024-01..2024-03)")
    p_pilot.set_defaults(func=cmd_pilot)

    p_imp = sub.add_parser("import-csv", help="Import authentic monthly Dukascopy CSV export")
    p_imp.add_argument("--csv", required=True)
    p_imp.add_argument("--year", type=int, required=True)
    p_imp.add_argument("--month", type=int, required=True)
    p_imp.add_argument("--source", default="dukascopy_csv")
    p_imp.set_defaults(func=cmd_import_csv)

    p_ev = sub.add_parser("import-ev-json-gz", help="Import manual EV Trading Labs .json.gz dataset (Q1 2024 pilot default)")
    p_ev.add_argument("--file", required=True, help="Path to XAUUSD_2024.json.gz or .json")
    p_ev.add_argument("--months", default="2024-01,2024-02,2024-03", help="Comma-separated YYYY-MM pilot months")
    p_ev.add_argument("--expected-bars", type=int, default=None)
    p_ev.add_argument("--expected-size-bytes", type=int, default=None)
    p_ev.add_argument("--expected-sha256", default="")
    p_ev.add_argument("--allow-skip-invalid", action="store_true", help="Disable strict whole-file rejection on bad OHLC")
    p_ev.set_defaults(func=cmd_import_ev)

    p_st = sub.add_parser("status", help="Print SQLite manifest status")
    p_st.set_defaults(func=cmd_status)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
