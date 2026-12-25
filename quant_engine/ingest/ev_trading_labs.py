"""Manual EV Trading Labs (.json.gz) historical XAUUSD M1 importer & schema inspector.

Published format (verified from https://evtradelabs.com/data documentation):
- Compressed `.json.gz` file containing 1 calendar year of candles (JSON array of objects).
- Fields: `ts` (Unix epoch seconds UTC, bar open time), `o, h, l, c` (Bid OHLC),
  `ao, ah, al, ac` (Ask OHLC), `v` (volume).

Strict integrity guarantees:
- Always inspects & reports actual file schema before validating.
- Strictly REJECTS the entire file if invalid OHLC values are detected (default strict mode).
- NEVER fabricates missing candles, Ask prices, or synthetic spreads.
- Records original source, filename, SHA-256 checksum, and UTC import timestamp in SQLite.
- Defaults extraction strictly to the Q1 2024 pilot months (2024-01, 2024-02, 2024-03).
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from quant_engine.config import INSTRUMENT, PILOT_MONTHS, TIMEFRAMES, QuantEngineConfig
from quant_engine.ingest.resample import resample_m1_candles
from quant_engine.ingest.validator import validate_and_audit_month
from quant_engine.manifest import QuantManifestStore
from quant_engine.schema import M1BidAskCandle, SpreadStatus
from quant_engine.storage import has_pyarrow, write_partition_atomic

EXPECTED_FIELDS = ("ts", "o", "h", "l", "c", "ao", "ah", "al", "ac", "v")
MAX_UNCOMPRESSED_BYTES = 150 * 1024 * 1024  # 150 MB decompression-bomb guard
SOURCE_ID = "ev_trading_labs_json_gz"


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _parse_ts_to_ms(raw: Any) -> tuple[int | None, str]:
    """Converts ts to UTC epoch milliseconds and reports detected unit."""
    if isinstance(raw, bool) or raw is None:
        return None, "invalid"
    if isinstance(raw, (int, float)):
        if not math.isfinite(raw) or raw <= 0:
            return None, "invalid"
        if raw >= 1e12:
            return int(raw), "unix_milliseconds"
        if raw >= 1e9:
            return int(round(raw * 1000.0)), "unix_seconds"
        return None, "out_of_range"
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return None, "invalid"
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            else:
                dt = dt.astimezone(timezone.utc)
            return int(dt.timestamp() * 1000), "iso_string"
        except ValueError:
            return None, "invalid"
    return None, "invalid"


def _decompress_json_payload(raw_bytes: bytes, filename: str) -> tuple[bytes, bool, str]:
    """Decompresses .json.gz safely with a strict uncompressed byte limit."""
    is_gzip = raw_bytes[:2] == b"\x1f\x8b" or filename.lower().endswith(".gz")
    if not is_gzip:
        if len(raw_bytes) > MAX_UNCOMPRESSED_BYTES:
            raise ValueError("Uncompressed JSON payload exceeds 150 MB safety limit.")
        return raw_bytes, False, "plain_json"

    import io

    chunks: list[bytes] = []
    total = 0
    with gzip.GzipFile(fileobj=io.BytesIO(raw_bytes), mode="rb") as gz:
        while True:
            chunk = gz.read(1 << 16)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_UNCOMPRESSED_BYTES:
                raise ValueError("GZIP decompression aborted: exceeds 150 MB safety limit.")
            chunks.append(chunk)
    return b"".join(chunks), True, "gzip_json"


def _parse_records(text: str) -> tuple[list[dict[str, Any]], dict[str, Any] | None, str]:
    """Parses JSON array, metadata wrapper object, or NDJSON without guessing silently."""
    stripped = text.strip()
    if not stripped:
        raise ValueError("Dataset JSON payload is empty.")
    try:
        parsed = json.loads(stripped)
        if isinstance(parsed, list):
            if not all(isinstance(x, dict) for x in parsed[:50]):
                raise ValueError("JSON array does not contain object candle records.")
            return [x for x in parsed if isinstance(x, dict)], None, "json_array"
        if isinstance(parsed, dict):
            for key in ("data", "bars", "candles", "records", "ohlc"):
                if isinstance(parsed.get(key), list):
                    meta = {k: v for k, v in parsed.items() if k != key}
                    rows = [x for x in parsed[key] if isinstance(x, dict)]
                    return rows, meta or None, f"json_wrapper.{key}"
            raise ValueError(
                f"JSON object wrapper has no recognized array key. Found keys: {sorted(parsed.keys())}"
            )
        raise ValueError(f"Unsupported top-level JSON type: {type(parsed).__name__}")
    except json.JSONDecodeError:
        # Attempt NDJSON fallback
        rows = []
        for line in stripped.splitlines():
            ln = line.strip()
            if not ln:
                continue
            obj = json.loads(ln)
            if not isinstance(obj, dict):
                raise ValueError("NDJSON line is not a JSON object.")
            rows.append(obj)
        return rows, None, "ndjson"


def _opt_finite_float(raw: Any) -> float | None:
    if isinstance(raw, bool) or raw is None or raw == "":
        return None
    try:
        val = float(raw)
        return val if math.isfinite(val) else None
    except (ValueError, TypeError):
        return None


def _is_valid_ohlc(o: float | None, h: float | None, l: float | None, c: float | None) -> tuple[bool, str | None]:
    vals = (o, h, l, c)
    if all(v is None for v in vals):
        return True, None  # absent side allowed (handled explicitly as unavailable)
    if any(v is None for v in vals):
        return False, "partial_null_ohlc"
    o_f, h_f, l_f, c_f = o, h, l, c  # type: ignore[assignment]
    if o_f <= 0 or h_f <= 0 or l_f <= 0 or c_f <= 0:
        return False, "non_positive_price"
    if l_f > h_f or o_f > h_f or o_f < l_f or c_f > h_f or c_f < l_f:
        return False, "ohlc_range_violation"
    return True, None


def inspect_schema(records: list[dict[str, Any]], container_kind: str, provider_meta: dict[str, Any] | None) -> dict[str, Any]:
    sample = records[: min(200, len(records))]
    observed_keys: set[str] = set()
    ts_units: set[str] = set()
    for r in sample:
        observed_keys.update(r.keys())
        _, unit = _parse_ts_to_ms(r.get("ts"))
        ts_units.add(unit)

    missing_expected = [k for k in EXPECTED_FIELDS if k not in observed_keys]
    extra_keys = sorted(observed_keys - set(EXPECTED_FIELDS))
    has_bid_ohlc = all(k in observed_keys for k in ("o", "h", "l", "c"))
    has_ask_ohlc = all(k in observed_keys for k in ("ao", "ah", "al", "ac"))

    return {
        "container_kind": container_kind,
        "record_count_raw": len(records),
        "observed_keys": sorted(observed_keys),
        "missing_expected_keys": missing_expected,
        "extra_keys": extra_keys,
        "detected_ts_units": sorted(ts_units),
        "has_bid_ohlc": has_bid_ohlc,
        "has_ask_ohlc": has_ask_ohlc,
        "has_volume": "v" in observed_keys,
        "schema_matches_ev_spec": "ts" in observed_keys and has_bid_ohlc,
        "embedded_metadata": provider_meta,
        "sample_first_record": records[0] if records else None,
        "sample_last_record": records[-1] if records else None,
    }


def _record_import_in_manifest(
    manifest: QuantManifestStore,
    *,
    filename: str,
    file_sha256: str,
    compressed_bytes: int,
    uncompressed_bytes: int,
    status: str,
    months: list[str],
    schema_report: dict[str, Any] | None,
    final_report: dict[str, Any],
) -> None:
    manifest._conn.execute(  # noqa: SLF001
        """
        CREATE TABLE IF NOT EXISTS manual_dataset_imports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL,
            original_filename TEXT NOT NULL,
            file_sha256 TEXT NOT NULL,
            compressed_size_bytes INTEGER NOT NULL,
            uncompressed_size_bytes INTEGER NOT NULL,
            status TEXT NOT NULL,
            months_extracted TEXT NOT NULL,
            imported_records INTEGER NOT NULL,
            duplicate_records INTEGER NOT NULL,
            invalid_ohlc_records INTEGER NOT NULL,
            parquet_export_status TEXT NOT NULL,
            schema_inspection_json TEXT,
            report_json TEXT NOT NULL,
            import_timestamp_utc TEXT NOT NULL
        );
        """
    )
    manifest._conn.execute(  # noqa: SLF001
        """
        INSERT INTO manual_dataset_imports (
            source, original_filename, file_sha256, compressed_size_bytes,
            uncompressed_size_bytes, status, months_extracted, imported_records,
            duplicate_records, invalid_ohlc_records, parquet_export_status,
            schema_inspection_json, report_json, import_timestamp_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            SOURCE_ID,
            filename,
            file_sha256,
            compressed_bytes,
            uncompressed_bytes,
            status,
            ",".join(months),
            int(final_report.get("imported_records", 0)),
            int(final_report.get("duplicate_records", 0)),
            int(final_report.get("invalid_ohlc_records", 0)),
            str(final_report.get("parquet_export_status", "NONE")),
            json.dumps(schema_report) if schema_report else None,
            json.dumps(final_report),
            datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        ),
    )
    manifest._conn.commit()  # noqa: SLF001


def import_ev_dataset(
    config: QuantEngineConfig,
    manifest: QuantManifestStore,
    file_path: Path,
    *,
    allowed_months: tuple[tuple[int, int], ...] = PILOT_MONTHS,
    expected_bars: int | None = None,
    expected_size_bytes: int | None = None,
    expected_sha256: str | None = None,
    strict_reject_invalid_ohlc: bool = True,
) -> dict[str, Any]:
    """Ingests a manually supplied EV Trading Labs XAUUSD `.json.gz` file."""
    import_ts = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    raw_bytes = file_path.read_bytes()
    file_sha256 = _sha256_bytes(raw_bytes)
    filename = file_path.name
    target_months = [f"{y:04d}-{m:02d}" for y, m in allowed_months]
    target_set = set(allowed_months)

    checksum_match = (
        None if not expected_sha256 else file_sha256.lower() == expected_sha256.strip().lower()
    )
    if checksum_match is False:
        report = {
            "status": "REJECTED_CHECKSUM_MISMATCH",
            "source": SOURCE_ID,
            "original_filename": filename,
            "file_sha256": file_sha256,
            "import_timestamp_utc": import_ts,
            "reason": "Uploaded file SHA-256 does not match expected provider checksum.",
            "imported_records": 0,
            "duplicate_records": 0,
            "invalid_ohlc_records": 0,
            "parquet_export_status": "SKIPPED_REJECTED",
        }
        _record_import_in_manifest(
            manifest,
            filename=filename,
            file_sha256=file_sha256,
            compressed_bytes=len(raw_bytes),
            uncompressed_bytes=0,
            status="REJECTED_CHECKSUM_MISMATCH",
            months=target_months,
            schema_report=None,
            final_report=report,
        )
        return report

    uncompressed, was_gzip, encoding_kind = _decompress_json_payload(raw_bytes, filename)
    text = uncompressed.decode("utf-8")
    raw_records, provider_meta, container_kind = _parse_records(text)
    schema_report = inspect_schema(raw_records, container_kind, provider_meta)

    if not schema_report["schema_matches_ev_spec"]:
        report = {
            "status": "REJECTED_INVALID_SCHEMA",
            "source": SOURCE_ID,
            "original_filename": filename,
            "file_sha256": file_sha256,
            "import_timestamp_utc": import_ts,
            "encoding": encoding_kind,
            "schema_inspection": schema_report,
            "reason": f"Missing required EV Trading Labs keys (expected ts, o, h, l, c). Missing: {schema_report['missing_expected_keys']}",
            "imported_records": 0,
            "duplicate_records": 0,
            "invalid_ohlc_records": 0,
            "parquet_export_status": "SKIPPED_REJECTED",
        }
        _record_import_in_manifest(
            manifest,
            filename=filename,
            file_sha256=file_sha256,
            compressed_bytes=len(raw_bytes),
            uncompressed_bytes=len(uncompressed),
            status="REJECTED_INVALID_SCHEMA",
            months=target_months,
            schema_report=schema_report,
            final_report=report,
        )
        return report

    invalid_ts_count = 0
    invalid_ohlc_count = 0
    invalid_ohlc_samples: list[dict[str, Any]] = []
    bid_ask_inversions = 0
    out_of_pilot_count = 0
    seen_ts: set[int] = set()
    dup_ts_samples: list[str] = []
    duplicate_count = 0
    prev_ts: int | None = None
    out_of_order_count = 0

    by_month: dict[tuple[int, int], list[M1BidAskCandle]] = {ym: [] for ym in allowed_months}

    for idx, rec in enumerate(raw_records):
        ts_ms, _ = _parse_ts_to_ms(rec.get("ts"))
        if ts_ms is None:
            invalid_ts_count += 1
            if strict_reject_invalid_ohlc and len(invalid_ohlc_samples) < 10:
                invalid_ohlc_samples.append({"index": idx, "reason": "invalid_timestamp", "ts": rec.get("ts")})
            continue

        if prev_ts is not None and ts_ms < prev_ts:
            out_of_order_count += 1
        prev_ts = ts_ms

        bo = _opt_finite_float(rec.get("o"))
        bh = _opt_finite_float(rec.get("h"))
        bl = _opt_finite_float(rec.get("l"))
        bc = _opt_finite_float(rec.get("c"))
        ao = _opt_finite_float(rec.get("ao"))
        ah = _opt_finite_float(rec.get("ah"))
        al = _opt_finite_float(rec.get("al"))
        ac = _opt_finite_float(rec.get("ac"))
        vol = _opt_finite_float(rec.get("v"))

        bid_ok, bid_err = _is_valid_ohlc(bo, bh, bl, bc)
        ask_ok, ask_err = _is_valid_ohlc(ao, ah, al, ac)
        if not bid_ok or not ask_ok or bc is None:
            invalid_ohlc_count += 1
            if len(invalid_ohlc_samples) < 10:
                invalid_ohlc_samples.append(
                    {"index": idx, "ts": rec.get("ts"), "reason": bid_err or ask_err or "missing_bid_ohlc"}
                )
            continue

        dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc)
        ym = (dt.year, dt.month)
        if ym not in target_set:
            out_of_pilot_count += 1
            continue

        is_dup = ts_ms in seen_ts
        if is_dup:
            duplicate_count += 1
            if len(dup_ts_samples) < 10:
                dup_ts_samples.append(dt.isoformat().replace("+00:00", "Z"))
        else:
            seen_ts.add(ts_ms)

        has_bid = bc is not None
        has_ask = ac is not None
        if has_bid and has_ask:
            spread_open = round(ao - bo, 5) if (ao is not None and bo is not None) else None
            spread_close = round(ac - bc, 5)
            status: SpreadStatus = "AVAILABLE"
            if not is_dup and (ac < bc or (ao is not None and bo is not None and ao < bo)):
                bid_ask_inversions += 1
        else:
            spread_open = None
            spread_close = None
            status = "UNAVAILABLE_NO_ASK" if has_bid else "UNAVAILABLE_NO_BID"

        by_month[ym].append(
            M1BidAskCandle(
                timestamp_ms=ts_ms,
                timestamp_utc=dt.isoformat().replace("+00:00", "Z"),
                bid_open=bo,
                bid_high=bh,
                bid_low=bl,
                bid_close=bc,
                ask_open=ao,
                ask_high=ah,
                ask_low=al,
                ask_close=ac,
                bid_volume=vol if (vol is not None and vol >= 0) else None,
                ask_volume=None,  # EV format supplies single `v` field; never duplicate onto Ask
                spread_open=spread_open,
                spread_close=spread_close,
                spread_status=status,
                source="manual_csv",  # provenance recorded precisely in manifest/audit as ev_trading_labs_json_gz
            )
        )

    # Strict data integrity policy: reject entire file when invalid OHLC or timestamps exist
    if strict_reject_invalid_ohlc and (invalid_ohlc_count > 0 or invalid_ts_count > 0):
        report = {
            "status": "REJECTED_INVALID_OHLC",
            "source": SOURCE_ID,
            "original_filename": filename,
            "file_sha256": file_sha256,
            "import_timestamp_utc": import_ts,
            "was_gzip": was_gzip,
            "compressed_size_bytes": len(raw_bytes),
            "uncompressed_size_bytes": len(uncompressed),
            "total_records_in_file": len(raw_records),
            "invalid_ohlc_records": invalid_ohlc_count,
            "invalid_timestamp_records": invalid_ts_count,
            "invalid_samples": invalid_ohlc_samples,
            "imported_records": 0,
            "duplicate_records": duplicate_count,
            "schema_inspection": schema_report,
            "parquet_export_status": "SKIPPED_REJECTED",
            "reason": "Strict integrity guard rejected the file because invalid OHLC or timestamp records were detected.",
        }
        _record_import_in_manifest(
            manifest,
            filename=filename,
            file_sha256=file_sha256,
            compressed_bytes=len(raw_bytes),
            uncompressed_bytes=len(uncompressed),
            status="REJECTED_INVALID_OHLC",
            months=target_months,
            schema_report=schema_report,
            final_report=report,
        )
        return report

    parquet_ready = has_pyarrow()
    month_reports = []
    exported_files = []
    total_imported = 0
    total_paired = 0
    total_missing_unexpected = 0
    first_ts_overall: str | None = None
    last_ts_overall: str | None = None
    all_spreads: list[float] = []

    for year, month in allowed_months:
        raw_m = by_month[(year, month)]
        if not raw_m:
            continue
        valid_m1, mrep = validate_and_audit_month(
            year,
            month,
            raw_m,
            source=SOURCE_ID,
            status="COMMITTED",
            initial_corrupted=0,
            notes=[
                f"Imported from manual EV Trading Labs file: {filename}",
                f"Original file SHA-256: {file_sha256}",
            ],
        )
        m1_meta = write_partition_atomic(config.archive_root, year, month, "M1", valid_m1)
        mrep.file_path = m1_meta["file_path"]
        mrep.storage_format = m1_meta["storage_format"]
        mrep.sha256_checksum = m1_meta["sha256_checksum"]
        exported_files.append(m1_meta)

        manifest.upsert_batch(
            INSTRUMENT,
            year,
            month,
            "COMMITTED",
            timeframe="M1",
            source=SOURCE_ID,
            storage_format=m1_meta["storage_format"],
            file_path=m1_meta["file_path"],
            file_size_bytes=m1_meta["file_size_bytes"],
            sha256_checksum=m1_meta["sha256_checksum"],
            bar_count=mrep.bar_count,
            paired_bid_ask_count=mrep.paired_bid_ask_count,
            unexpected_missing_minutes=mrep.unexpected_missing_minutes,
        )

        # Build higher timeframes strictly from validated UTC M1 bars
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
                source=SOURCE_ID,
                storage_format=tf_meta["storage_format"],
                file_path=tf_meta["file_path"],
                file_size_bytes=tf_meta["file_size_bytes"],
                sha256_checksum=tf_meta["sha256_checksum"],
                bar_count=len(tf_bars),
                paired_bid_ask_count=sum(1 for b in tf_bars if b.spread_status == "AVAILABLE"),
            )

        total_imported += mrep.bar_count
        total_paired += mrep.paired_bid_ask_count
        total_missing_unexpected += mrep.unexpected_missing_minutes
        if mrep.first_bar_utc and (first_ts_overall is None or mrep.first_bar_utc < first_ts_overall):
            first_ts_overall = mrep.first_bar_utc
        if mrep.last_bar_utc and (last_ts_overall is None or mrep.last_bar_utc > last_ts_overall):
            last_ts_overall = mrep.last_bar_utc
        all_spreads.extend(c.spread_close for c in valid_m1 if c.spread_close is not None and c.spread_close >= 0)
        month_reports.append(mrep.to_dict())

    all_spreads.sort()

    def _pct(vals: list[float], p: float) -> float | None:
        if not vals:
            return None
        idx = int(round((len(vals) - 1) * (p / 100.0)))
        return round(vals[idx], 5)

    meta_cmp = {
        "expected_bars_annual": expected_bars,
        "actual_bars_in_file": len(raw_records),
        "bars_delta": None if expected_bars is None else len(raw_records) - expected_bars,
        "expected_size_bytes": expected_size_bytes,
        "actual_size_bytes": len(raw_bytes),
        "size_delta_bytes": None if expected_size_bytes is None else len(raw_bytes) - expected_size_bytes,
        "expected_sha256": expected_sha256,
        "sha256_match": checksum_match,
    }

    parquet_status = (
        "PARQUET_ZSTD_EXPORTED"
        if parquet_ready and total_imported > 0
        else "PARQUET_UNAVAILABLE_CSV_GZ_FALLBACK (install pyarrow in .venv-quant)"
        if total_imported > 0
        else "NO_PILOT_RECORDS_FOUND"
    )

    final_report = {
        "status": "COMMITTED" if total_imported > 0 else "EMPTY_PILOT_SLICE",
        "source": SOURCE_ID,
        "provider_url": "https://evtradelabs.com/data",
        "original_filename": filename,
        "file_sha256": file_sha256,
        "import_timestamp_utc": import_ts,
        "was_gzip": was_gzip,
        "compressed_size_bytes": len(raw_bytes),
        "uncompressed_size_bytes": len(uncompressed),
        "pilot_months_requested": target_months,
        "total_records_in_file": len(raw_records),
        "out_of_pilot_records_ignored": out_of_pilot_count,
        "imported_records": total_imported,
        "paired_bid_ask_records": total_paired,
        "bid_ask_consistency": {
            "paired_pct": round((total_paired / total_imported) * 100.0, 2) if total_imported else 0.0,
            "inversions_detected": bid_ask_inversions,
            "invalid_ohlc_records": invalid_ohlc_count,
            "out_of_order_timestamps": out_of_order_count,
        },
        "duplicate_records": duplicate_count,
        "duplicate_samples_utc": dup_ts_samples,
        "invalid_ohlc_records": invalid_ohlc_count,
        "invalid_timestamp_records": invalid_ts_count,
        "first_timestamp_utc": first_ts_overall,
        "last_timestamp_utc": last_ts_overall,
        "missing_candles_unexpected_minutes": total_missing_unexpected,
        "spread_statistics": {
            "available": len(all_spreads) > 0,
            "mean": round(sum(all_spreads) / len(all_spreads), 5) if all_spreads else None,
            "p50": _pct(all_spreads, 50),
            "p95": _pct(all_spreads, 95),
            "p99": _pct(all_spreads, 99),
            "max": round(all_spreads[-1], 5) if all_spreads else None,
        },
        "parquet_export_status": parquet_status,
        "exported_m1_partitions": exported_files,
        "schema_inspection": schema_report,
        "provider_metadata_comparison": meta_cmp,
        "monthly_reports": month_reports,
        "remaining_years_imported": False,
    }

    out_audit = config.audit_dir / "ev_2024_q1_import_report.json"
    out_audit.parent.mkdir(parents=True, exist_ok=True)
    out_audit.write_text(json.dumps(final_report, indent=2), encoding="utf-8")
    _record_import_in_manifest(
        manifest,
        filename=filename,
        file_sha256=file_sha256,
        compressed_bytes=len(raw_bytes),
        uncompressed_bytes=len(uncompressed),
        status=str(final_report["status"]),
        months=target_months,
        schema_report=schema_report,
        final_report=final_report,
    )
    return final_report
