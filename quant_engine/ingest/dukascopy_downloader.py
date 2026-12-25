"""Resumable monthly Dukascopy XAUUSD M1 Bid/Ask downloader + CSV importer.

Safety & honesty rules:
- Skips already-COMMITTED months whose SHA-256 matches on disk.
- Writes atomically via `.tmp` files before renaming.
- Respects HTTP 429 rate limits immediately (never hammers Dukascopy endpoints).
- NEVER fabricates Bid/Ask prices or synthetic spreads when data is missing or blocked.
"""

from __future__ import annotations

import calendar
import csv
import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from quant_engine.config import (
    DUKASCOPY_BASE_URL,
    INSTRUMENT,
    TIMEFRAMES,
    QuantEngineConfig,
)
from quant_engine.ingest.dukascopy_bi5 import SideM1Bar, decode_m1_candles_bi5, merge_bid_ask_m1_bars
from quant_engine.ingest.resample import resample_m1_candles
from quant_engine.ingest.validator import validate_and_audit_month
from quant_engine.manifest import QuantManifestStore
from quant_engine.schema import M1BidAskCandle, MonthlyAuditReport, SpreadStatus
from quant_engine.storage import write_partition_atomic


class RateLimitError(RuntimeError):
    def __init__(self, status: int, url: str, message: str = "") -> None:
        super().__init__(message or f"HTTP {status} from {url}")
        self.status = status
        self.url = url


FetchFn = Callable[[str], tuple[int, bytes]]


def default_http_fetch(url: str, timeout: float, user_agent: str) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": user_agent})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status), resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read() if hasattr(exc, "read") else b""
        return int(exc.code), body
    except Exception:
        return 0, b""


def dukascopy_m1_url(year: int, month: int, day: int, side: str) -> str:
    """Dukascopy uses 0-indexed months (00=Jan .. 11=Dec)."""
    return f"{DUKASCOPY_BASE_URL}/{INSTRUMENT}/{year:04d}/{month - 1:02d}/{day:02d}/{side}_candles_min_1.bi5"


def _save_monthly_audit(config: QuantEngineConfig, manifest: QuantManifestStore, report: MonthlyAuditReport) -> Path:
    audit_dir = config.audit_dir / "monthly"
    audit_dir.mkdir(parents=True, exist_ok=True)
    fp = audit_dir / f"{report.year:04d}-{report.month:02d}.audit.json"
    fp.write_text(json.dumps(report.to_dict(), indent=2), encoding="utf-8")
    manifest.save_audit(
        "MONTHLY",
        INSTRUMENT,
        report.to_dict(),
        year=report.year,
        month=report.month,
        report_path=str(fp),
    )
    return fp


def ingest_month_from_dukascopy(
    config: QuantEngineConfig,
    manifest: QuantManifestStore,
    year: int,
    month: int,
    *,
    fetch_fn: FetchFn | None = None,
    build_all_timeframes: bool = True,
) -> MonthlyAuditReport:
    """Downloads, validates, audits, and commits one (year, month) batch atomically."""
    if manifest.is_committed_and_valid(INSTRUMENT, year, month, "M1"):
        manifest.log_event(year, month, "SKIPPED_VALID", "Existing SHA-256 verified batch reused.")
        existing_audit = config.audit_dir / "monthly" / f"{year:04d}-{month:02d}.audit.json"
        if existing_audit.is_file():
            data = json.loads(existing_audit.read_text(encoding="utf-8"))
            return MonthlyAuditReport(**data)

    http_fetch: FetchFn = fetch_fn or (
        lambda u: default_http_fetch(u, config.request_timeout_sec, config.user_agent)
    )
    manifest.upsert_batch(INSTRUMENT, year, month, "DOWNLOADING", source="dukascopy_bi5_m1", increment_attempts=True)

    _, days_in_month = calendar.monthrange(year, month)
    bid_bars: list[SideM1Bar] = []
    ask_bars: list[SideM1Bar] = []
    corrupted = 0
    notes: list[str] = []
    last_http_status: int | None = None
    http_errors = 0
    consecutive_errors = 0
    rate_limited = False
    aborted_unreachable = False

    for day in range(1, days_in_month + 1):
        day_utc = datetime(year, month, day, tzinfo=timezone.utc)
        for side in ("BID", "ASK"):
            url = dukascopy_m1_url(year, month, day, side)
            status_code = 0
            payload = b""
            for attempt in range(config.max_retries + 1):
                status_code, payload = http_fetch(url)
                last_http_status = status_code or last_http_status
                if status_code in (200, 404):
                    break
                if status_code == 429:
                    rate_limited = True
                    notes.append(f"HTTP 429 rate-limited on {year:04d}-{month:02d}-{day:02d} {side} ({url})")
                    break
                if attempt < config.max_retries:
                    time.sleep(config.backoff_base_sec * (2 ** attempt))

            if rate_limited and config.stop_on_rate_limit:
                break
            if status_code == 404:
                consecutive_errors = 0
                continue  # weekend / holiday / empty day on Dukascopy
            if status_code != 200:
                http_errors += 1
                consecutive_errors += 1
                notes.append(f"HTTP {status_code} on {year:04d}-{month:02d}-{day:02d} {side}")
                if consecutive_errors >= 3:
                    aborted_unreachable = True
                    notes.append("Circuit breaker opened after 3 consecutive upstream errors/timeouts.")
                    break
                continue
            consecutive_errors = 0
            bars, bad = decode_m1_candles_bi5(payload, day_utc)
            corrupted += bad
            if side == "BID":
                bid_bars.extend(bars)
            else:
                ask_bars.extend(bars)
        if (rate_limited and config.stop_on_rate_limit) or aborted_unreachable:
            break

    if rate_limited:
        _, report = validate_and_audit_month(
            year,
            month,
            [],
            source="dukascopy_bi5_m1",
            status="RATE_LIMITED",
            initial_corrupted=corrupted,
            notes=notes + [
                "Download halted immediately to respect Dukascopy rate limiting (HTTP 429).",
                "No synthetic prices or spreads were generated. Re-run from a non-throttled IP or use CSV drop-in importer.",
            ],
        )
        manifest.upsert_batch(
            INSTRUMENT,
            year,
            month,
            "RATE_LIMITED",
            source="dukascopy_bi5_m1",
            last_http_status=429,
            last_error=notes[0] if notes else "HTTP 429 rate-limited",
        )
        manifest.log_event(year, month, "RATE_LIMITED", notes[0] if notes else "HTTP 429")
        _save_monthly_audit(config, manifest, report)
        return report

    merged = merge_bid_ask_m1_bars(bid_bars, ask_bars)
    if not merged:
        final_status = "FAILED" if http_errors > 0 else "EMPTY_SOURCE"
        if http_errors > 0:
            notes.append(f"No bars retrieved due to {http_errors} upstream HTTP/timeout error(s).")
        else:
            notes.append("Upstream returned zero bars for this month.")
        _, report = validate_and_audit_month(
            year,
            month,
            [],
            source="dukascopy_bi5_m1",
            status=final_status,
            initial_corrupted=corrupted,
            notes=notes,
        )
        manifest.upsert_batch(
            INSTRUMENT,
            year,
            month,
            final_status,
            source="dukascopy_bi5_m1",
            last_http_status=last_http_status,
            last_error=notes[-1],
        )
        _save_monthly_audit(config, manifest, report)
        return report

    manifest.upsert_batch(INSTRUMENT, year, month, "VALIDATING", source="dukascopy_bi5_m1")
    valid_m1, report = validate_and_audit_month(
        year,
        month,
        merged,
        source="dukascopy_bi5_m1",
        status="COMMITTED",
        initial_corrupted=corrupted,
        notes=notes,
    )

    m1_meta = write_partition_atomic(config.archive_root, year, month, "M1", valid_m1)
    report.file_path = m1_meta["file_path"]
    report.storage_format = m1_meta["storage_format"]
    report.sha256_checksum = m1_meta["sha256_checksum"]

    manifest.upsert_batch(
        INSTRUMENT,
        year,
        month,
        "COMMITTED",
        timeframe="M1",
        source="dukascopy_bi5_m1",
        storage_format=m1_meta["storage_format"],
        file_path=m1_meta["file_path"],
        file_size_bytes=m1_meta["file_size_bytes"],
        sha256_checksum=m1_meta["sha256_checksum"],
        bar_count=report.bar_count,
        paired_bid_ask_count=report.paired_bid_ask_count,
        unexpected_missing_minutes=report.unexpected_missing_minutes,
        last_http_status=200,
        last_error=None,
    )

    if build_all_timeframes:
        for tf in TIMEFRAMES:
            if tf == "M1":
                continue
            tf_bars = resample_m1_candles(valid_m1, tf)
            tf_meta = write_partition_atomic(config.archive_root, year, month, tf, tf_bars)
            manifest.upsert_batch(
                INSTRUMENT,
                year,
                month,
                "COMMITTED",
                timeframe=tf,
                source="dukascopy_bi5_m1",
                storage_format=tf_meta["storage_format"],
                file_path=tf_meta["file_path"],
                file_size_bytes=tf_meta["file_size_bytes"],
                sha256_checksum=tf_meta["sha256_checksum"],
                bar_count=len(tf_bars),
                paired_bid_ask_count=sum(1 for b in tf_bars if b.spread_status == "AVAILABLE"),
            )

    manifest.log_event(year, month, "COMMITTED", f"{report.bar_count} bars ({m1_meta['storage_format']})")
    _save_monthly_audit(config, manifest, report)
    return report


def import_csv_month(
    config: QuantEngineConfig,
    manifest: QuantManifestStore,
    csv_path: Path,
    year: int,
    month: int,
    *,
    source_label: str = "dukascopy_csv",
) -> MonthlyAuditReport:
    """Offline fallback importer for authentic Dukascopy Bid/Ask CSV exports."""
    candles: list[M1BidAskCandle] = []
    corrupted = 0
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            norm = {k.strip().lower(): (v.strip() if v is not None else "") for k, v in row.items() if k}
            ts_raw = norm.get("timestamp_utc") or norm.get("gmt time") or norm.get("time") or norm.get("date")
            if not ts_raw:
                corrupted += 1
                continue
            try:
                if "GMT" in ts_raw and len(ts_raw) >= 19 and ts_raw[2] == "." and ts_raw[5] == ".":
                    dt = datetime.strptime(ts_raw[:19], "%d.%m.%Y %H:%M:%S").replace(tzinfo=timezone.utc)
                else:
                    dt = datetime.fromisoformat(ts_raw.replace("Z", "+00:00")).astimezone(timezone.utc)
            except ValueError:
                corrupted += 1
                continue

            def _opt_float(*keys: str) -> float | None:
                for k in keys:
                    val = norm.get(k, "")
                    if val != "":
                        try:
                            return float(val)
                        except ValueError:
                            return None
                return None

            bo = _opt_float("bid_open", "bidopen", "open")
            bh = _opt_float("bid_high", "bidhigh", "high")
            bl = _opt_float("bid_low", "bidlow", "low")
            bc = _opt_float("bid_close", "bidclose", "close")
            ao = _opt_float("ask_open", "askopen")
            ah = _opt_float("ask_high", "askhigh")
            al = _opt_float("ask_low", "asklow")
            ac = _opt_float("ask_close", "askclose", "ask")
            bvol = _opt_float("bid_volume", "volume")
            avol = _opt_float("ask_volume")
            has_bid = bc is not None
            has_ask = ac is not None
            status: SpreadStatus = (
                "AVAILABLE" if (has_bid and has_ask) else "UNAVAILABLE_NO_ASK" if has_bid else "UNAVAILABLE_NO_BID"
            )
            candles.append(
                M1BidAskCandle(
                    timestamp_ms=int(dt.timestamp() * 1000),
                    timestamp_utc=dt.isoformat().replace("+00:00", "Z"),
                    bid_open=bo,
                    bid_high=bh,
                    bid_low=bl,
                    bid_close=bc,
                    ask_open=ao,
                    ask_high=ah,
                    ask_low=al,
                    ask_close=ac,
                    bid_volume=bvol,
                    ask_volume=avol,
                    spread_open=round(ao - bo, 5) if (ao is not None and bo is not None) else None,
                    spread_close=round(ac - bc, 5) if (ac is not None and bc is not None) else None,
                    spread_status=status,
                    source="dukascopy_csv" if "dukascopy" in source_label.lower() else "manual_csv",
                )
            )

    valid_m1, report = validate_and_audit_month(
        year, month, candles, source=source_label, status="COMMITTED" if candles else "EMPTY_SOURCE", initial_corrupted=corrupted
    )
    if valid_m1:
        meta = write_partition_atomic(config.archive_root, year, month, "M1", valid_m1)
        report.file_path = meta["file_path"]
        report.storage_format = meta["storage_format"]
        report.sha256_checksum = meta["sha256_checksum"]
        manifest.upsert_batch(
            INSTRUMENT,
            year,
            month,
            "COMMITTED",
            timeframe="M1",
            source=source_label,
            storage_format=meta["storage_format"],
            file_path=meta["file_path"],
            file_size_bytes=meta["file_size_bytes"],
            sha256_checksum=meta["sha256_checksum"],
            bar_count=report.bar_count,
            paired_bid_ask_count=report.paired_bid_ask_count,
            unexpected_missing_minutes=report.unexpected_missing_minutes,
        )
        for tf in TIMEFRAMES:
            if tf == "M1":
                continue
            tf_bars = resample_m1_candles(valid_m1, tf)
            write_partition_atomic(config.archive_root, year, month, tf, tf_bars)
    _save_monthly_audit(config, manifest, report)
    return report
