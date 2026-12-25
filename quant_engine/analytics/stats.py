"""Historical statistical, volatility, session, weekday & intraday minute analysis.

Works in two modes:
- Full scientific stack (`pandas`, `numpy`, `scipy`, `scikit-learn`, `ta`) when installed in a worker venv.
- Clean stdlib fallback for summary metrics & unit tests inside minimal runtimes.
NEVER invents missing observations or claims statistical validity below MIN_SAMPLE_BARS.
"""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from quant_engine.schema import M1BidAskCandle

MIN_SAMPLE_BARS = 100


def detect_scientific_stack() -> dict[str, bool]:
    out: dict[str, bool] = {}
    for mod in ("pandas", "numpy", "scipy", "sklearn", "ta", "pyarrow", "duckdb"):
        try:
            __import__(mod)
            out[mod] = True
        except ImportError:
            out[mod] = False
    return out


def _primary_session_utc(dt: datetime) -> str:
    h = dt.hour
    if 12 <= h < 16:
        return "LONDON_NY_OVERLAP"
    if 7 <= h < 16:
        return "LONDON"
    if 12 <= h < 21:
        return "NEW_YORK"
    return "ASIAN"


def summarize_m1_statistics(candles: list[M1BidAskCandle]) -> dict[str, Any]:
    """Computes strictly descriptive return, range, spread, session, weekday & minute stats."""
    valid = [c for c in candles if c.bid_open is not None and c.bid_high is not None and c.bid_low is not None and c.bid_close is not None and c.bid_open > 0]
    if not valid:
        return {
            "sample_bars": 0,
            "insufficient_sample": True,
            "disclaimer": "No valid Bid OHLC candles supplied. Zero fabricated statistics.",
            "by_weekday": {},
            "by_session": {},
            "by_hour_utc": {},
            "by_minute_of_hour": {},
            "spread_coverage_pct": 0.0,
        }

    by_wd: dict[str, list[tuple[float, float]]] = defaultdict(list)
    by_sess: dict[str, list[tuple[float, float]]] = defaultdict(list)
    by_hr: dict[str, list[tuple[float, float]]] = defaultdict(list)
    by_min: dict[str, list[tuple[float, float]]] = defaultdict(list)
    returns_bps: list[float] = []
    ranges: list[float] = []
    spreads: list[float] = []

    weekdays = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
    for c in valid:
        dt = datetime.fromtimestamp(c.timestamp_ms / 1000.0, tz=timezone.utc)
        ret_bps = ((c.bid_close - c.bid_open) / c.bid_open) * 10_000.0  # type: ignore[operator]
        rng = c.bid_high - c.bid_low  # type: ignore[operator]
        returns_bps.append(ret_bps)
        ranges.append(rng)
        if c.spread_status == "AVAILABLE" and c.spread_close is not None:
            spreads.append(c.spread_close)
        by_wd[weekdays[dt.weekday()]].append((ret_bps, rng))
        by_sess[_primary_session_utc(dt)].append((ret_bps, rng))
        by_hr[f"{dt.hour:02d}"].append((ret_bps, rng))
        by_min[f"{dt.minute:02d}"].append((ret_bps, rng))

    def _agg(bucket: dict[str, list[tuple[float, float]]]) -> dict[str, dict[str, float | int]]:
        res: dict[str, dict[str, float | int]] = {}
        for k in sorted(bucket.keys()):
            items = bucket[k]
            n = len(items)
            avg_r = sum(x[0] for x in items) / n
            avg_rng = sum(x[1] for x in items) / n
            bull = sum(1 for x in items if x[0] > 0) / n * 100.0
            res[k] = {
                "bars": n,
                "avg_return_bps": round(avg_r, 3),
                "avg_range": round(avg_rng, 4),
                "bullish_pct": round(bull, 2),
            }
        return res

    mean_ret = sum(returns_bps) / len(returns_bps)
    var_ret = sum((r - mean_ret) ** 2 for r in returns_bps) / max(1, len(returns_bps) - 1)
    std_ret = math.sqrt(var_ret)

    return {
        "sample_bars": len(valid),
        "insufficient_sample": len(valid) < MIN_SAMPLE_BARS,
        "mean_return_bps": round(mean_ret, 4),
        "volatility_bps_std": round(std_ret, 4),
        "avg_range": round(sum(ranges) / len(ranges), 4),
        "spread_coverage_pct": round((len(spreads) / len(valid)) * 100.0, 2),
        "avg_real_spread": round(sum(spreads) / len(spreads), 5) if spreads else None,
        "by_weekday": _agg(by_wd),
        "by_session": _agg(by_sess),
        "by_hour_utc": _agg(by_hr),
        "by_minute_of_hour": _agg(by_min),
        "scientific_stack": detect_scientific_stack(),
        "disclaimer": "Historical descriptive statistics do NOT guarantee future returns.",
    }
