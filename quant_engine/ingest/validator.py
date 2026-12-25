"""Strict OHLC, Bid/Ask parity, duplicate, spread-anomaly & DST-aware missing-candle validator."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

from quant_engine.config import (
    ABNORMAL_SPREAD_THRESHOLD,
    INSTRUMENT,
    MAX_PLAUSIBLE_PRICE,
    MIN_PLAUSIBLE_PRICE,
    is_expected_xauusd_market_closed,
)
from quant_engine.schema import M1BidAskCandle, MonthlyAuditReport, YearlyAuditReport


def _check_ohlc_side(
    o: float | None,
    h: float | None,
    l: float | None,
    c: float | None,
    label: str,
) -> list[str]:
    issues: list[str] = []
    vals = (o, h, l, c)
    if all(v is None for v in vals):
        return issues
    if any(v is None for v in vals):
        issues.append(f"{label}_partial_null")
        return issues
    o_f, h_f, l_f, c_f = float(o), float(h), float(l), float(c)  # type: ignore[arg-type]
    if not all(math.isfinite(x) and x > 0 for x in (o_f, h_f, l_f, c_f)):
        issues.append(f"{label}_non_positive_or_nan")
        return issues
    if l_f > h_f or o_f > h_f or o_f < l_f or c_f > h_f or c_f < l_f:
        issues.append(f"{label}_ohlc_inconsistent")
    if any(x < MIN_PLAUSIBLE_PRICE or x > MAX_PLAUSIBLE_PRICE for x in (o_f, h_f, l_f, c_f)):
        issues.append(f"{label}_price_out_of_band")
    return issues


def _percentile(sorted_vals: list[float], pct: float) -> float | None:
    if not sorted_vals:
        return None
    idx = (len(sorted_vals) - 1) * (pct / 100.0)
    lo = int(math.floor(idx))
    hi = int(math.ceil(idx))
    if lo == hi:
        return round(sorted_vals[lo], 5)
    frac = idx - lo
    return round(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac, 5)


def validate_and_audit_month(
    year: int,
    month: int,
    raw_candles: list[M1BidAskCandle],
    *,
    source: str,
    status: str = "COMMITTED",
    initial_corrupted: int = 0,
    notes: list[str] | None = None,
) -> tuple[list[M1BidAskCandle], MonthlyAuditReport]:
    """Validates a month's M1 candles, deduplicates deterministically, and emits an audit report.

    Preserves authentic spread anomalies (tagged, never silently dropped or altered).
    """
    extra_notes = list(notes or [])
    duplicate_timestamps = 0
    corrupted_records = initial_corrupted
    ohlc_violations = 0
    bid_ask_inversions = 0
    spread_anomaly_count = 0

    dedup: dict[int, M1BidAskCandle] = {}
    for c in raw_candles:
        issues: list[str] = []
        bid_issues = _check_ohlc_side(c.bid_open, c.bid_high, c.bid_low, c.bid_close, "bid")
        ask_issues = _check_ohlc_side(c.ask_open, c.ask_high, c.ask_low, c.ask_close, "ask")
        issues.extend(bid_issues)
        issues.extend(ask_issues)

        if any("non_positive_or_nan" in i or "partial_null" in i for i in issues):
            corrupted_records += 1
            continue
        if any("ohlc_inconsistent" in i for i in issues):
            ohlc_violations += 1
            corrupted_records += 1
            continue

        # Check Bid/Ask parity strictly when both sides exist
        if c.bid_close is not None and c.ask_close is not None:
            if c.ask_close < c.bid_close:
                bid_ask_inversions += 1
                issues.append("bid_ask_inverted_close")
            if c.ask_open is not None and c.bid_open is not None and c.ask_open < c.bid_open:
                issues.append("bid_ask_inverted_open")
            spread_val = c.ask_close - c.bid_close
            c.spread_close = round(spread_val, 5)
            c.spread_open = (
                round(c.ask_open - c.bid_open, 5)
                if (c.ask_open is not None and c.bid_open is not None)
                else None
            )
            c.spread_status = "AVAILABLE"
            if spread_val > ABNORMAL_SPREAD_THRESHOLD:
                spread_anomaly_count += 1
                issues.append("abnormal_spread_gt_5")
        else:
            # Never fabricate spread when either side is absent
            c.spread_open = None
            c.spread_close = None
            if c.bid_close is not None:
                c.spread_status = "UNAVAILABLE_NO_ASK"
            elif c.ask_close is not None:
                c.spread_status = "UNAVAILABLE_NO_BID"
            else:
                corrupted_records += 1
                continue

        c.anomalies = sorted(set(c.anomalies + issues))
        if c.timestamp_ms in dedup:
            duplicate_timestamps += 1
        dedup[c.timestamp_ms] = c

    valid = [dedup[k] for k in sorted(dedup.keys())]
    bid_count = sum(1 for c in valid if c.bid_close is not None)
    ask_count = sum(1 for c in valid if c.ask_close is not None)
    paired_count = sum(1 for c in valid if c.spread_status == "AVAILABLE")
    spreads = sorted(c.spread_close for c in valid if c.spread_close is not None and c.spread_close >= 0)

    # DST-aware missing-minute analysis across the full UTC calendar month
    present_minutes = {c.timestamp_ms // 60_000 for c in valid}
    month_start = datetime(year, month, 1, tzinfo=timezone.utc)
    if month == 12:
        month_end = datetime(year + 1, 1, 1, tzinfo=timezone.utc)
    else:
        month_end = datetime(year, month + 1, 1, tzinfo=timezone.utc)

    expected_closure_minutes = 0
    unexpected_missing_minutes = 0
    unexpected_gaps: list[dict[str, Any]] = []
    gap_start: datetime | None = None
    gap_len = 0

    cur = month_start
    while cur < month_end:
        minute_key = int(cur.timestamp()) // 60
        if minute_key not in present_minutes:
            if is_expected_xauusd_market_closed(cur):
                expected_closure_minutes += 1
                if gap_start is not None:
                    unexpected_gaps.append(
                        {
                            "start_utc": gap_start.isoformat().replace("+00:00", "Z"),
                            "end_utc": (cur - timedelta(minutes=1)).isoformat().replace("+00:00", "Z"),
                            "missing_minutes": gap_len,
                        }
                    )
                    gap_start = None
                    gap_len = 0
            else:
                unexpected_missing_minutes += 1
                if gap_start is None:
                    gap_start = cur
                    gap_len = 1
                else:
                    gap_len += 1
        else:
            if gap_start is not None:
                unexpected_gaps.append(
                    {
                        "start_utc": gap_start.isoformat().replace("+00:00", "Z"),
                        "end_utc": (cur - timedelta(minutes=1)).isoformat().replace("+00:00", "Z"),
                        "missing_minutes": gap_len,
                    }
                )
                gap_start = None
                gap_len = 0
        cur += timedelta(minutes=1)

    if gap_start is not None:
        unexpected_gaps.append(
            {
                "start_utc": gap_start.isoformat().replace("+00:00", "Z"),
                "end_utc": (month_end - timedelta(minutes=1)).isoformat().replace("+00:00", "Z"),
                "missing_minutes": gap_len,
            }
        )

    spread_stats: dict[str, float | None] = {
        "mean": round(sum(spreads) / len(spreads), 5) if spreads else None,
        "p50": _percentile(spreads, 50),
        "p95": _percentile(spreads, 95),
        "p99": _percentile(spreads, 99),
        "max": round(spreads[-1], 5) if spreads else None,
    }

    report = MonthlyAuditReport(
        instrument=INSTRUMENT,
        year=year,
        month=month,
        source=source,
        status=status,
        bar_count=len(valid),
        bid_bar_count=bid_count,
        ask_bar_count=ask_count,
        paired_bid_ask_count=paired_count,
        spread_available_pct=round((paired_count / len(valid)) * 100.0, 2) if valid else 0.0,
        duplicate_timestamps=duplicate_timestamps,
        corrupted_records=corrupted_records,
        ohlc_violations=ohlc_violations,
        bid_ask_inversions=bid_ask_inversions,
        spread_anomaly_count=spread_anomaly_count,
        spread_stats=spread_stats,
        expected_closure_minutes=expected_closure_minutes,
        unexpected_missing_minutes=unexpected_missing_minutes,
        unexpected_gaps=unexpected_gaps[:50],  # cap report size cleanly
        first_bar_utc=valid[0].timestamp_utc if valid else None,
        last_bar_utc=valid[-1].timestamp_utc if valid else None,
        sha256_checksum=None,
        storage_format=None,
        file_path=None,
        notes=extra_notes,
        generated_at_utc=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    )
    return valid, report


def aggregate_yearly_audit(year: int, monthly_reports: list[MonthlyAuditReport]) -> YearlyAuditReport:
    committed = sum(1 for r in monthly_reports if r.status == "COMMITTED")
    failed = sum(1 for r in monthly_reports if r.status == "FAILED")
    rate_limited = sum(1 for r in monthly_reports if r.status == "RATE_LIMITED")
    return YearlyAuditReport(
        instrument=INSTRUMENT,
        year=year,
        months_expected=12,
        months_committed=committed,
        months_failed=failed,
        months_rate_limited=rate_limited,
        total_bars=sum(r.bar_count for r in monthly_reports),
        total_paired_bid_ask=sum(r.paired_bid_ask_count for r in monthly_reports),
        total_duplicates=sum(r.duplicate_timestamps for r in monthly_reports),
        total_corrupted=sum(r.corrupted_records for r in monthly_reports),
        total_unexpected_missing_minutes=sum(r.unexpected_missing_minutes for r in monthly_reports),
        completeness_pct=round((committed / 12.0) * 100.0, 2),
        monthly_summaries=[
            {
                "month": r.month,
                "status": r.status,
                "bar_count": r.bar_count,
                "spread_available_pct": r.spread_available_pct,
                "unexpected_missing_minutes": r.unexpected_missing_minutes,
                "sha256_checksum": r.sha256_checksum,
            }
            for r in monthly_reports
        ],
        generated_at_utc=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    )
