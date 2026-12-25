"""Hive-partitioned atomic storage writer (year=YYYY/month=MM/timeframe=TF/).

Storage format honesty:
- Uses Apache Parquet (ZSTD compressed) via `pyarrow` whenever installed.
- Falls back to lossless gzipped CSV (`part-000.csv.gz`) when `pyarrow` is unavailable
  in a minimal stdlib-only runtime, and explicitly labels the format string so downstream
  readers NEVER confuse CSV.GZ with Parquet.
"""

from __future__ import annotations

import csv
import gzip
import os
from pathlib import Path
from typing import Any

from quant_engine.config import partition_dir
from quant_engine.manifest import compute_sha256_file
from quant_engine.schema import M1BidAskCandle

CSV_COLUMNS: tuple[str, ...] = (
    "timestamp_ms",
    "timestamp_utc",
    "bid_open",
    "bid_high",
    "bid_low",
    "bid_close",
    "ask_open",
    "ask_high",
    "ask_low",
    "ask_close",
    "bid_volume",
    "ask_volume",
    "spread_open",
    "spread_close",
    "spread_status",
    "source",
    "anomalies",
)


def has_pyarrow() -> bool:
    try:
        import pyarrow  # noqa: F401
        import pyarrow.parquet  # noqa: F401

        return True
    except ImportError:
        return False


def _row_to_flat_dict(c: M1BidAskCandle) -> dict[str, Any]:
    return {
        "timestamp_ms": c.timestamp_ms,
        "timestamp_utc": c.timestamp_utc,
        "bid_open": c.bid_open,
        "bid_high": c.bid_high,
        "bid_low": c.bid_low,
        "bid_close": c.bid_close,
        "ask_open": c.ask_open,
        "ask_high": c.ask_high,
        "ask_low": c.ask_low,
        "ask_close": c.ask_close,
        "bid_volume": c.bid_volume,
        "ask_volume": c.ask_volume,
        "spread_open": c.spread_open,
        "spread_close": c.spread_close,
        "spread_status": c.spread_status,
        "source": c.source,
        "anomalies": ";".join(c.anomalies) if c.anomalies else "",
    }


def write_partition_atomic(
    archive_root: Path,
    year: int,
    month: int,
    timeframe: str,
    candles: list[M1BidAskCandle],
) -> dict[str, Any]:
    """Atomically writes candles into year=YYYY/month=MM/timeframe=TF/ and returns metadata."""
    out_dir = partition_dir(archive_root, year, month, timeframe)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = [_row_to_flat_dict(c) for c in candles]

    if has_pyarrow():
        import pyarrow as pa
        import pyarrow.parquet as pq

        target = out_dir / "part-000.parquet"
        tmp = out_dir / "part-000.parquet.tmp"
        table = pa.Table.from_pylist(rows)
        pq.write_table(table, str(tmp), compression="zstd")
        os.replace(tmp, target)
        storage_format = "parquet_zstd"
    else:
        target = out_dir / "part-000.csv.gz"
        tmp = out_dir / "part-000.csv.gz.tmp"
        with gzip.open(tmp, "wt", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(CSV_COLUMNS))
            writer.writeheader()
            writer.writerows(rows)
        os.replace(tmp, target)
        storage_format = "csv_gzip_fallback"

    return {
        "file_path": str(target),
        "storage_format": storage_format,
        "file_size_bytes": target.stat().st_size,
        "sha256_checksum": compute_sha256_file(target),
        "row_count": len(rows),
    }


def read_partition(file_path: Path) -> list[dict[str, Any]]:
    """Reads back a Parquet or csv.gz partition into flat row dictionaries."""
    if file_path.suffix == ".parquet":
        import pyarrow.parquet as pq

        return pq.read_table(str(file_path)).to_pylist()
    with gzip.open(file_path, "rt", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        out: list[dict[str, Any]] = []
        for row in reader:
            parsed: dict[str, Any] = dict(row)
            parsed["timestamp_ms"] = int(row["timestamp_ms"])
            for col in (
                "bid_open",
                "bid_high",
                "bid_low",
                "bid_close",
                "ask_open",
                "ask_high",
                "ask_low",
                "ask_close",
                "bid_volume",
                "ask_volume",
                "spread_open",
                "spread_close",
            ):
                val = row.get(col, "")
                parsed[col] = float(val) if val not in ("", None) else None
            out.append(parsed)
        return out
