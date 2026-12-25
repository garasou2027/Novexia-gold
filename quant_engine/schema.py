"""Canonical data structures for M1 Bid/Ask candles, audits, and QuantToGeminiPayloadV2."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Literal

SpreadStatus = Literal["AVAILABLE", "UNAVAILABLE_NO_ASK", "UNAVAILABLE_NO_BID", "UNAVAILABLE_BOTH"]
DataSourceKind = Literal["dukascopy_bi5_m1", "dukascopy_bi5_ticks", "dukascopy_csv", "manual_csv"]
BatchStatus = Literal["PENDING", "DOWNLOADING", "VALIDATING", "COMMITTED", "RATE_LIMITED", "FAILED", "EMPTY_SOURCE"]


@dataclass
class M1BidAskCandle:
    """Single UTC M1 bar preserving authentic Bid and Ask quotes separately.

    Rule: NEVER synthesize Ask from Bid or Bid from Ask. When one side is missing
    from the upstream feed, keep its OHLC fields None and set spread_status accordingly.
    """

    timestamp_ms: int
    timestamp_utc: str
    bid_open: float | None
    bid_high: float | None
    bid_low: float | None
    bid_close: float | None
    ask_open: float | None
    ask_high: float | None
    ask_low: float | None
    ask_close: float | None
    bid_volume: float | None
    ask_volume: float | None
    spread_open: float | None
    spread_close: float | None
    spread_status: SpreadStatus
    source: DataSourceKind
    anomalies: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class MissingGapRecord:
    start_utc: str
    end_utc: str
    missing_minutes: int
    classification: Literal["EXPECTED_CLOSURE", "UNEXPECTED_GAP"]


@dataclass
class MonthlyAuditReport:
    instrument: str
    year: int
    month: int
    source: str
    status: str
    bar_count: int
    bid_bar_count: int
    ask_bar_count: int
    paired_bid_ask_count: int
    spread_available_pct: float
    duplicate_timestamps: int
    corrupted_records: int
    ohlc_violations: int
    bid_ask_inversions: int
    spread_anomaly_count: int
    spread_stats: dict[str, float | None]  # p50, p95, p99, max, mean (None if unavailable)
    expected_closure_minutes: int
    unexpected_missing_minutes: int
    unexpected_gaps: list[dict[str, Any]]
    first_bar_utc: str | None
    last_bar_utc: str | None
    sha256_checksum: str | None
    storage_format: str | None
    file_path: str | None
    notes: list[str]
    generated_at_utc: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class YearlyAuditReport:
    instrument: str
    year: int
    months_expected: int
    months_committed: int
    months_failed: int
    months_rate_limited: int
    total_bars: int
    total_paired_bid_ask: int
    total_duplicates: int
    total_corrupted: int
    total_unexpected_missing_minutes: int
    completeness_pct: float
    monthly_summaries: list[dict[str, Any]]
    generated_at_utc: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class QuantToGeminiPayloadV2:
    """Read-only structured interface passed from Quant Engine V2 to Gemini.

    Gemini interprets ONLY these precomputed, provenance-tagged measurements.
    It must NEVER invent prices, historical results, spreads, or win probabilities.
    """

    schema_version: str
    provenance: dict[str, Any]
    computed_indicators: dict[str, Any]
    market_structure: dict[str, Any]
    historical_context: dict[str, Any]
    macro_context: dict[str, Any]
    risk_and_decision: dict[str, Any]
    missing_data_notes: list[str]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
