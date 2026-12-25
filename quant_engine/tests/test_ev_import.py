"""Unit tests for the EV Trading Labs (.json.gz) manual historical XAUUSD M1 importer."""

from __future__ import annotations

import gzip
import hashlib
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from quant_engine.config import PILOT_MONTHS, QuantEngineConfig
from quant_engine.ingest.ev_trading_labs import import_ev_dataset
from quant_engine.manifest import QuantManifestStore


def _make_ev_bar(ts_sec: int, **overrides: object) -> dict[str, object]:
    bar: dict[str, object] = {
        "ts": ts_sec,
        "o": 2060.0,
        "h": 2061.0,
        "l": 2059.5,
        "c": 2060.4,
        "ao": 2060.3,
        "ah": 2061.3,
        "al": 2059.8,
        "ac": 2060.7,
        "v": 31.5,
    }
    bar.update(overrides)
    return bar


class TestEvTradingLabsImporter(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.cfg = QuantEngineConfig.from_env(self.root / "archive")
        self.manifest = QuantManifestStore(self.cfg.manifest_db_path)
        self.jan2_1000 = int(datetime(2024, 1, 2, 10, 0, tzinfo=timezone.utc).timestamp())
        self.feb1_1000 = int(datetime(2024, 2, 1, 10, 0, tzinfo=timezone.utc).timestamp())
        self.apr1_1000 = int(datetime(2024, 4, 1, 10, 0, tzinfo=timezone.utc).timestamp())

    def tearDown(self) -> None:
        self.manifest.close()
        self._tmp.cleanup()

    def _write_gz_json(self, name: str, payload: object) -> Path:
        path = self.root / name
        data = gzip.compress(json.dumps(payload).encode("utf-8"))
        path.write_bytes(data)
        return path

    def test_valid_q1_pilot_import_resamples_and_updates_sqlite_manifest(self) -> None:
        records = [
            _make_ev_bar(self.jan2_1000, o=2060.0, h=2061.0, l=2059.5, c=2060.4, ao=2060.3, ah=2061.3, al=2059.8, ac=2060.7),
            _make_ev_bar(self.jan2_1000 + 60, o=2060.4, h=2061.2, l=2060.1, c=2060.9, ao=2060.9, ah=2061.7, al=2060.6, ac=2061.4),
            _make_ev_bar(self.jan2_1000),  # duplicate
            _make_ev_bar(self.feb1_1000, o=2040.0, h=2041.0, l=2039.8, c=2040.5, ao=2040.2, ah=2041.2, al=2040.0, ac=2040.7),
            _make_ev_bar(self.apr1_1000),  # out of Q1 2024 pilot
        ]
        fp = self._write_gz_json("XAUUSD_2024.json.gz", records)
        sha = hashlib.sha256(fp.read_bytes()).hexdigest()

        report = import_ev_dataset(
            self.cfg,
            self.manifest,
            fp,
            allowed_months=PILOT_MONTHS,
            expected_bars=5,
            expected_size_bytes=fp.stat().st_size,
            expected_sha256=sha,
        )

        self.assertEqual(report["status"], "COMMITTED")
        self.assertTrue(report["was_gzip"])
        self.assertEqual(report["total_records_in_file"], 5)
        self.assertEqual(report["out_of_pilot_records_ignored"], 1)
        self.assertEqual(report["imported_records"], 3)
        self.assertEqual(report["paired_bid_ask_records"], 3)
        self.assertEqual(report["duplicate_records"], 1)
        self.assertEqual(report["invalid_ohlc_records"], 0)
        self.assertEqual(report["bid_ask_consistency"]["paired_pct"], 100.0)
        self.assertEqual(report["bid_ask_consistency"]["inversions_detected"], 0)
        self.assertTrue(report["spread_statistics"]["available"])
        self.assertAlmostEqual(report["spread_statistics"]["mean"], 0.33333, places=4)
        self.assertTrue(report["schema_inspection"]["schema_matches_ev_spec"])
        self.assertEqual(report["provider_metadata_comparison"]["bars_delta"], 0)
        self.assertEqual(report["provider_metadata_comparison"]["size_delta_bytes"], 0)
        self.assertTrue(report["provider_metadata_comparison"]["sha256_match"])
        self.assertFalse(report["remaining_years_imported"])
        self.assertEqual(report["first_timestamp_utc"], "2024-01-02T10:00:00Z")
        self.assertEqual(report["last_timestamp_utc"], "2024-02-01T10:00:00Z")
        self.assertGreater(report["missing_candles_unexpected_minutes"], 0)
        self.assertTrue((self.cfg.audit_dir / "ev_2024_q1_import_report.json").exists())

        # Verify SQLite manual_dataset_imports audit row persisted
        conn = sqlite3.connect(self.cfg.manifest_db_path)
        try:
            row = conn.execute(
                "SELECT source, original_filename, file_sha256, status, imported_records, duplicate_records FROM manual_dataset_imports"
            ).fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row[0], "ev_trading_labs_json_gz")
            self.assertEqual(row[1], "XAUUSD_2024.json.gz")
            self.assertEqual(row[2], sha)
            self.assertEqual(row[3], "COMMITTED")
            self.assertEqual(row[4], 3)
            self.assertEqual(row[5], 1)
        finally:
            conn.close()

    def test_strict_rejection_on_invalid_ohlc(self) -> None:
        fp = self._write_gz_json(
            "bad_ohlc.json.gz",
            [
                _make_ev_bar(self.jan2_1000),
                _make_ev_bar(self.jan2_1000 + 60, h=2050.0),  # invalid high < low/open/close
            ],
        )
        report = import_ev_dataset(self.cfg, self.manifest, fp)
        self.assertEqual(report["status"], "REJECTED_INVALID_OHLC")
        self.assertEqual(report["invalid_ohlc_records"], 1)
        self.assertEqual(report["imported_records"], 0)
        self.assertEqual(report["parquet_export_status"], "SKIPPED_REJECTED")

    def test_rejection_on_checksum_mismatch_and_invalid_schema(self) -> None:
        fp = self._write_gz_json("XAUUSD_2024.json.gz", [_make_ev_bar(self.jan2_1000)])
        r_sha = import_ev_dataset(self.cfg, self.manifest, fp, expected_sha256="a" * 64)
        self.assertEqual(r_sha["status"], "REJECTED_CHECKSUM_MISMATCH")

        bad_schema = self._write_gz_json("bad_schema.json.gz", [{"t": self.jan2_1000, "price": 2060.0}])
        r_sch = import_ev_dataset(self.cfg, self.manifest, bad_schema)
        self.assertEqual(r_sch["status"], "REJECTED_INVALID_SCHEMA")
        self.assertFalse(r_sch["schema_inspection"]["schema_matches_ev_spec"])

    def test_wrapper_json_and_missing_ask_never_fabricate_spread(self) -> None:
        fp = self._write_gz_json(
            "wrapper_bid_only.json.gz",
            {
                "instrument": "XAUUSD",
                "bars": [
                    {"ts": self.jan2_1000, "o": 2060.0, "h": 2060.8, "l": 2059.6, "c": 2060.3, "v": 10},
                ],
            },
        )
        report = import_ev_dataset(self.cfg, self.manifest, fp)
        self.assertEqual(report["status"], "COMMITTED")
        self.assertEqual(report["schema_inspection"]["container_kind"], "json_wrapper.bars")
        self.assertFalse(report["schema_inspection"]["has_ask_ohlc"])
        self.assertEqual(report["paired_bid_ask_records"], 0)
        self.assertFalse(report["spread_statistics"]["available"])
        self.assertIsNone(report["spread_statistics"]["mean"])


if __name__ == "__main__":
    unittest.main()
