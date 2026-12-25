"""SQLite WAL metadata manifest for resumable monthly ingestion & SHA-256 verification."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def compute_sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


class QuantManifestStore:
    """Tracks every (year, month) batch state, checksum, row count, and audit report."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(self.db_path))
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.execute("PRAGMA foreign_keys=ON;")
        self._init_schema()

    def _init_schema(self) -> None:
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS monthly_batches (
                instrument TEXT NOT NULL,
                year INTEGER NOT NULL,
                month INTEGER NOT NULL,
                timeframe TEXT NOT NULL DEFAULT 'M1',
                status TEXT NOT NULL,
                source TEXT,
                storage_format TEXT,
                file_path TEXT,
                file_size_bytes INTEGER,
                sha256_checksum TEXT,
                bar_count INTEGER NOT NULL DEFAULT 0,
                paired_bid_ask_count INTEGER NOT NULL DEFAULT 0,
                unexpected_missing_minutes INTEGER NOT NULL DEFAULT 0,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_http_status INTEGER,
                last_error TEXT,
                updated_at_utc TEXT NOT NULL,
                committed_at_utc TEXT,
                PRIMARY KEY (instrument, year, month, timeframe)
            );

            CREATE TABLE IF NOT EXISTS audit_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope TEXT NOT NULL,          -- 'MONTHLY' | 'YEARLY' | 'PILOT'
                instrument TEXT NOT NULL,
                year INTEGER,
                month INTEGER,
                report_path TEXT,
                payload_json TEXT NOT NULL,
                created_at_utc TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ingestion_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                year INTEGER NOT NULL,
                month INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                detail TEXT,
                created_at_utc TEXT NOT NULL
            );
            """
        )
        self._conn.commit()

    @staticmethod
    def _now_utc() -> str:
        return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    def get_batch(self, instrument: str, year: int, month: int, timeframe: str = "M1") -> dict[str, Any] | None:
        row = self._conn.execute(
            """
            SELECT * FROM monthly_batches
            WHERE instrument = ? AND year = ? AND month = ? AND timeframe = ?
            """,
            (instrument, year, month, timeframe),
        ).fetchone()
        return dict(row) if row else None

    def is_committed_and_valid(self, instrument: str, year: int, month: int, timeframe: str = "M1") -> bool:
        """Returns True ONLY if status is COMMITTED, file exists on disk, and SHA-256 matches."""
        rec = self.get_batch(instrument, year, month, timeframe)
        if not rec or rec["status"] != "COMMITTED":
            return False
        fp = rec.get("file_path")
        expected = rec.get("sha256_checksum")
        if not fp or not expected:
            return False
        path = Path(fp)
        if not path.is_file():
            return False
        return compute_sha256_file(path) == expected

    def upsert_batch(
        self,
        instrument: str,
        year: int,
        month: int,
        status: str,
        *,
        timeframe: str = "M1",
        source: str | None = None,
        storage_format: str | None = None,
        file_path: str | None = None,
        file_size_bytes: int | None = None,
        sha256_checksum: str | None = None,
        bar_count: int = 0,
        paired_bid_ask_count: int = 0,
        unexpected_missing_minutes: int = 0,
        increment_attempts: bool = False,
        last_http_status: int | None = None,
        last_error: str | None = None,
    ) -> None:
        now = self._now_utc()
        existing = self.get_batch(instrument, year, month, timeframe)
        attempts = (existing["attempts"] if existing else 0) + (1 if increment_attempts else 0)
        committed_at = now if status == "COMMITTED" else (existing["committed_at_utc"] if existing else None)
        self._conn.execute(
            """
            INSERT INTO monthly_batches (
                instrument, year, month, timeframe, status, source, storage_format,
                file_path, file_size_bytes, sha256_checksum, bar_count,
                paired_bid_ask_count, unexpected_missing_minutes, attempts,
                last_http_status, last_error, updated_at_utc, committed_at_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(instrument, year, month, timeframe) DO UPDATE SET
                status = excluded.status,
                source = COALESCE(excluded.source, monthly_batches.source),
                storage_format = COALESCE(excluded.storage_format, monthly_batches.storage_format),
                file_path = COALESCE(excluded.file_path, monthly_batches.file_path),
                file_size_bytes = COALESCE(excluded.file_size_bytes, monthly_batches.file_size_bytes),
                sha256_checksum = COALESCE(excluded.sha256_checksum, monthly_batches.sha256_checksum),
                bar_count = excluded.bar_count,
                paired_bid_ask_count = excluded.paired_bid_ask_count,
                unexpected_missing_minutes = excluded.unexpected_missing_minutes,
                attempts = excluded.attempts,
                last_http_status = excluded.last_http_status,
                last_error = excluded.last_error,
                updated_at_utc = excluded.updated_at_utc,
                committed_at_utc = excluded.committed_at_utc
            """,
            (
                instrument,
                year,
                month,
                timeframe,
                status,
                source,
                storage_format,
                file_path,
                file_size_bytes,
                sha256_checksum,
                bar_count,
                paired_bid_ask_count,
                unexpected_missing_minutes,
                attempts,
                last_http_status,
                last_error,
                now,
                committed_at,
            ),
        )
        self._conn.commit()

    def log_event(self, year: int, month: int, event_type: str, detail: str = "") -> None:
        self._conn.execute(
            "INSERT INTO ingestion_events (year, month, event_type, detail, created_at_utc) VALUES (?, ?, ?, ?, ?)",
            (year, month, event_type, detail[:500], self._now_utc()),
        )
        self._conn.commit()

    def save_audit(
        self,
        scope: str,
        instrument: str,
        payload: dict[str, Any],
        *,
        year: int | None = None,
        month: int | None = None,
        report_path: str | None = None,
    ) -> None:
        self._conn.execute(
            """
            INSERT INTO audit_reports (scope, instrument, year, month, report_path, payload_json, created_at_utc)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (scope, instrument, year, month, report_path, json.dumps(payload), self._now_utc()),
        )
        self._conn.commit()

    def list_batches(self, instrument: str = "XAUUSD", timeframe: str = "M1") -> list[dict[str, Any]]:
        rows = self._conn.execute(
            """
            SELECT * FROM monthly_batches
            WHERE instrument = ? AND timeframe = ?
            ORDER BY year ASC, month ASC
            """,
            (instrument, timeframe),
        ).fetchall()
        return [dict(r) for r in rows]

    def close(self) -> None:
        self._conn.close()
