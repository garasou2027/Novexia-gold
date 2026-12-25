"""Comprehensive unittest suite for NOVEXIA Quant Engine V2.0 (stdlib-only runnable)."""

from __future__ import annotations

import lzma
import struct
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from quant_engine.analytics.stats import summarize_m1_statistics
from quant_engine.config import QuantEngineConfig, is_expected_xauusd_market_closed, partition_dir
from quant_engine.contracts.quant_to_gemini_v2 import (
    build_quant_to_gemini_payload,
    verify_gemini_response_grounding,
)
from quant_engine.ingest.dukascopy_bi5 import (
    SideM1Bar,
    decode_m1_candles_bi5,
    decode_ticks_bi5_to_m1,
    merge_bid_ask_m1_bars,
)
from quant_engine.ingest.dukascopy_downloader import import_csv_month, ingest_month_from_dukascopy
from quant_engine.ingest.resample import resample_m1_candles
from quant_engine.ingest.validator import aggregate_yearly_audit, validate_and_audit_month
from quant_engine.manifest import QuantManifestStore
from quant_engine.schema import M1BidAskCandle
from quant_engine.storage import read_partition, write_partition_atomic


def _pack_m1_bi5(rows: list[tuple[int, float, float, float, float, float]]) -> bytes:
    """Packs (sec_delta, open, close, low, high, vol) into official Dukascopy .bi5 bytes."""
    buf = bytearray()
    for sec, o, c, l, h, vol in rows:
        buf.extend(struct.pack(">IIIIIf", sec, int(o * 1000), int(c * 1000), int(l * 1000), int(h * 1000), vol))
    return lzma.compress(bytes(buf))


def _make_m1(minute_idx: int, *, with_ask: bool = True, spread: float = 0.35, start_ts_ms: int | None = None) -> M1BidAskCandle:
    base = start_ts_ms if start_ts_ms is not None else int(datetime(2024, 1, 2, 10, 0, tzinfo=timezone.utc).timestamp() * 1000)
    ts = base + minute_idx * 60_000
    bo = 2060.0 + minute_idx * 0.1
    bh = bo + 0.5
    bl = bo - 0.3
    bc = bo + 0.2
    return M1BidAskCandle(
        timestamp_ms=ts,
        timestamp_utc=datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
        bid_open=round(bo, 5),
        bid_high=round(bh, 5),
        bid_low=round(bl, 5),
        bid_close=round(bc, 5),
        ask_open=round(bo + spread, 5) if with_ask else None,
        ask_high=round(bh + spread, 5) if with_ask else None,
        ask_low=round(bl + spread, 5) if with_ask else None,
        ask_close=round(bc + spread, 5) if with_ask else None,
        bid_volume=10.0,
        ask_volume=12.0 if with_ask else None,
        spread_open=round(spread, 5) if with_ask else None,
        spread_close=round(spread, 5) if with_ask else None,
        spread_status="AVAILABLE" if with_ask else "UNAVAILABLE_NO_ASK",
        source="dukascopy_bi5_m1",
    )


class TestQuantEngineV2(unittest.TestCase):
    def test_decode_m1_candles_and_ticks_bi5(self) -> None:
        day = datetime(2024, 1, 2, tzinfo=timezone.utc)
        raw_bid = _pack_m1_bi5([(0, 2060.1, 2060.4, 2059.9, 2060.5, 5.5), (60, 2060.4, 2060.2, 2060.0, 2060.6, 4.0)])
        bars, bad = decode_m1_candles_bi5(raw_bid, day)
        self.assertEqual(bad, 0)
        self.assertEqual(len(bars), 2)
        self.assertAlmostEqual(bars[0].open, 2060.1, places=3)

        # Merge Bid-only bars -> NEVER fabricate Ask or spread
        merged_bid_only = merge_bid_ask_m1_bars(bars, [])
        self.assertEqual(merged_bid_only[0].spread_status, "UNAVAILABLE_NO_ASK")
        self.assertIsNone(merged_bid_only[0].ask_close)
        self.assertIsNone(merged_bid_only[0].spread_close)

        # Corrupt LZMA fails cleanly
        empty_bars, err = decode_m1_candles_bi5(b"not-lzma", day)
        self.assertEqual(empty_bars, [])
        self.assertEqual(err, 1)

        # Tick decoder produces real paired Bid/Ask M1 OHLC
        tick_bytes = struct.pack(">IIIff", 1000, 2061400, 2061000, 1.0, 1.5) + struct.pack(">IIIff", 25000, 2061800, 2061300, 2.0, 1.0)
        tick_bars, t_bad = decode_ticks_bi5_to_m1(lzma.compress(tick_bytes), datetime(2024, 1, 2, 10, tzinfo=timezone.utc))
        self.assertEqual(t_bad, 0)
        self.assertEqual(len(tick_bars), 1)
        self.assertEqual(tick_bars[0].spread_status, "AVAILABLE")
        self.assertAlmostEqual(tick_bars[0].spread_close or 0.0, 0.5, places=3)

    def test_validator_catches_duplicates_ohlc_errors_spread_anomalies_and_missing_gaps(self) -> None:
        good1 = _make_m1(0, spread=0.3)
        dup = _make_m1(0, spread=0.3)
        wide_spread = _make_m1(1, spread=7.5)  # genuine spike -> keep & tag
        no_ask = _make_m1(2, with_ask=False)
        bad_ohlc = _make_m1(3)
        bad_ohlc.bid_high = 2000.0  # lower than open/low -> reject
        inverted = _make_m1(4, spread=-0.4)  # ask < bid -> tag inversion

        valid, rep = validate_and_audit_month(
            2024, 1, [good1, dup, wide_spread, no_ask, bad_ohlc, inverted], source="dukascopy_bi5_m1"
        )
        self.assertEqual(len(valid), 4)
        self.assertEqual(rep.duplicate_timestamps, 1)
        self.assertEqual(rep.ohlc_violations, 1)
        self.assertEqual(rep.spread_anomaly_count, 1)
        self.assertEqual(rep.bid_ask_inversions, 1)
        self.assertEqual(rep.paired_bid_ask_count, 3)
        self.assertGreater(rep.expected_closure_minutes, 0)
        self.assertGreater(rep.unexpected_missing_minutes, 0)

        # Ensure Saturday & Jan 1 classified as expected closures, Tuesday 10:00 UTC is NOT
        self.assertTrue(is_expected_xauusd_market_closed(datetime(2024, 1, 6, 12, 0, tzinfo=timezone.utc)))
        self.assertTrue(is_expected_xauusd_market_closed(datetime(2024, 1, 1, 12, 0, tzinfo=timezone.utc)))
        self.assertFalse(is_expected_xauusd_market_closed(datetime(2024, 1, 2, 10, 0, tzinfo=timezone.utc)))

    def test_resampler_preserves_bid_ask_and_null_spreads(self) -> None:
        bars = [_make_m1(i, with_ask=(i < 5)) for i in range(10)]
        m5 = resample_m1_candles(bars, "M5")
        self.assertEqual(len(m5), 2)
        self.assertEqual(m5[0].spread_status, "AVAILABLE")
        self.assertAlmostEqual(m5[0].spread_close or 0.0, 0.35, places=3)
        self.assertEqual(m5[1].spread_status, "UNAVAILABLE_NO_ASK")
        self.assertIsNone(m5[1].spread_close)

    def test_manifest_resume_checksum_and_downloader_rate_limit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = QuantEngineConfig.from_env(Path(tmp))
            manifest = QuantManifestStore(cfg.manifest_db_path)
            try:
                bid_bytes = _pack_m1_bi5([(0, 2060.0, 2060.3, 2059.8, 2060.5, 2.0)])
                ask_bytes = _pack_m1_bi5([(0, 2060.4, 2060.7, 2060.2, 2060.9, 2.0)])
                calls = {"count": 0}

                def fake_fetch(url: str) -> tuple[int, bytes]:
                    calls["count"] += 1
                    if "/02/" in url:
                        return 200, bid_bytes if "BID" in url else ask_bytes
                    return 404, b""

                rep1 = ingest_month_from_dukascopy(cfg, manifest, 2024, 1, fetch_fn=fake_fetch)
                self.assertEqual(rep1.status, "COMMITTED")
                self.assertEqual(rep1.bar_count, 1)
                self.assertTrue(manifest.is_committed_and_valid("XAUUSD", 2024, 1, "M1"))
                self.assertTrue(partition_dir(cfg.archive_root, 2024, 1, "H1").is_dir())

                # Second call MUST skip without hitting network
                prev_calls = calls["count"]
                rep2 = ingest_month_from_dukascopy(cfg, manifest, 2024, 1, fetch_fn=fake_fetch)
                self.assertEqual(rep2.status, "COMMITTED")
                self.assertEqual(calls["count"], prev_calls)

                # Tamper file -> checksum invalidation triggers false
                Path(rep1.file_path).write_bytes(b"corrupted")  # type: ignore[arg-type]
                self.assertFalse(manifest.is_committed_and_valid("XAUUSD", 2024, 1, "M1"))

                # Rate limit (HTTP 429) halts immediately and never fabricates bars
                rl_calls = {"count": 0}

                def rl_fetch(_url: str) -> tuple[int, bytes]:
                    rl_calls["count"] += 1
                    return 429, b"rate limited"

                rep_rl = ingest_month_from_dukascopy(cfg, manifest, 2024, 2, fetch_fn=rl_fetch)
                self.assertEqual(rep_rl.status, "RATE_LIMITED")
                self.assertEqual(rep_rl.bar_count, 0)
                self.assertEqual(rl_calls["count"], 1)

                yearly = aggregate_yearly_audit(2024, [rep1, rep_rl])
                self.assertEqual(yearly.months_committed, 1)
                self.assertEqual(yearly.months_rate_limited, 1)
            finally:
                manifest.close()

    def test_storage_roundtrip_and_csv_importer(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = QuantEngineConfig.from_env(Path(tmp))
            bars = [_make_m1(0), _make_m1(1, with_ask=False)]
            meta = write_partition_atomic(cfg.archive_root, 2024, 3, "M1", bars)
            loaded = read_partition(Path(meta["file_path"]))
            self.assertEqual(len(loaded), 2)
            self.assertEqual(loaded[0]["spread_status"], "AVAILABLE")
            self.assertIsNone(loaded[1]["spread_close"])

            csv_fp = Path(tmp) / "sample.csv"
            csv_fp.write_text(
                "Gmt time,BidOpen,BidHigh,BidLow,BidClose,AskOpen,AskHigh,AskLow,AskClose,Volume\n"
                "02.01.2024 10:00:00.000 GMT+0000,2060.0,2060.5,2059.8,2060.2,2060.3,2060.8,2060.1,2060.5,12\n"
                "bad_row,1,2,3,4,5,6,7,8,9\n",
                encoding="utf-8",
            )
            manifest = QuantManifestStore(cfg.manifest_db_path)
            try:
                rep = import_csv_month(cfg, manifest, csv_fp, 2024, 1)
                self.assertEqual(rep.bar_count, 1)
                self.assertEqual(rep.corrupted_records, 1)
                self.assertEqual(rep.paired_bid_ask_count, 1)
            finally:
                manifest.close()

    def test_analytics_and_quant_to_gemini_contract_grounding(self) -> None:
        bars = [_make_m1(i, with_ask=False) for i in range(10)]
        stats = summarize_m1_statistics(bars)
        self.assertTrue(stats["insufficient_sample"])
        self.assertIsNone(stats["avg_real_spread"])

        payload = build_quant_to_gemini_payload(
            mode="HISTORICAL_RESEARCH",
            data_status="ARCHIVE",
            utc_timestamp="2024-01-02T10:00:00Z",
            algiers_timestamp="2024-01-02 11:00:00 DZ",
            computed_indicators={"adx14": 24.5, "vwap": None},
            market_structure={"bias": "NEUTRAL"},
            historical_context=stats,
            macro_context={"risk": "NORMAL"},
            direction="WAIT",
            entry_price=2060.0,  # MUST be scrubbed to None for WAIT
            stop_loss=2055.0,
            tp1=2070.0,
            tp2=2075.0,
            tp3=2080.0,
            raw_score=31.0,
            calibrated_probability=None,
            spread=None,
            spread_status="UNAVAILABLE_NO_ASK",
            protection_gate_status="OK",
        )
        self.assertIsNone(payload.risk_and_decision["entry_price"])
        self.assertFalse(payload.provenance["is_live_signal_eligible"])

        ok, violations = verify_gemini_response_grounding(
            payload,
            {
                "conclusion_direction": "BUY",
                "market_context": "Buy now with 78% win probability!",
            },
        )
        self.assertFalse(ok)
        self.assertEqual(len(violations), 3)


if __name__ == "__main__":
    unittest.main()
