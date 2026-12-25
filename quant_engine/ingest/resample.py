"""Deterministic UTC resampler: M1 Bid/Ask -> M5, M15, M30, H1, H4, D1.

Preserves authentic Bid and Ask OHLC separately. Spread stays None whenever
either Bid or Ask is unavailable in the bucket boundary bars.
"""

from __future__ import annotations

from datetime import datetime, timezone

from quant_engine.config import TIMEFRAME_SECONDS
from quant_engine.schema import M1BidAskCandle, SpreadStatus


def resample_m1_candles(m1_candles: list[M1BidAskCandle], target_tf: str) -> list[M1BidAskCandle]:
    if target_tf not in TIMEFRAME_SECONDS:
        raise ValueError(f"Unsupported timeframe: {target_tf}")
    if target_tf == "M1":
        return list(m1_candles)
    if not m1_candles:
        return []

    bucket_ms = TIMEFRAME_SECONDS[target_tf] * 1000
    ordered = sorted(m1_candles, key=lambda c: c.timestamp_ms)
    buckets: dict[int, list[M1BidAskCandle]] = {}
    for c in ordered:
        key = (c.timestamp_ms // bucket_ms) * bucket_ms
        buckets.setdefault(key, []).append(c)

    out: list[M1BidAskCandle] = []
    for key in sorted(buckets.keys()):
        group = buckets[key]
        bids = [c for c in group if c.bid_close is not None and c.bid_open is not None and c.bid_high is not None and c.bid_low is not None]
        asks = [c for c in group if c.ask_close is not None and c.ask_open is not None and c.ask_high is not None and c.ask_low is not None]

        bo = bids[0].bid_open if bids else None
        bh = max(c.bid_high for c in bids) if bids else None  # type: ignore[type-var]
        bl = min(c.bid_low for c in bids) if bids else None  # type: ignore[type-var]
        bc = bids[-1].bid_close if bids else None
        bv = round(sum(c.bid_volume or 0.0 for c in bids), 4) if bids and any(c.bid_volume is not None for c in bids) else None

        ao = asks[0].ask_open if asks else None
        ah = max(c.ask_high for c in asks) if asks else None  # type: ignore[type-var]
        al = min(c.ask_low for c in asks) if asks else None  # type: ignore[type-var]
        ac = asks[-1].ask_close if asks else None
        av = round(sum(c.ask_volume or 0.0 for c in asks), 4) if asks and any(c.ask_volume is not None for c in asks) else None

        if bids and asks:
            status: SpreadStatus = "AVAILABLE"
            spread_open = round(ao - bo, 5) if (ao is not None and bo is not None) else None
            spread_close = round(ac - bc, 5) if (ac is not None and bc is not None) else None
        elif bids:
            status = "UNAVAILABLE_NO_ASK"
            spread_open = None
            spread_close = None
        elif asks:
            status = "UNAVAILABLE_NO_BID"
            spread_open = None
            spread_close = None
        else:
            continue

        anomalies = sorted({a for c in group for a in c.anomalies})
        out.append(
            M1BidAskCandle(
                timestamp_ms=key,
                timestamp_utc=datetime.fromtimestamp(key / 1000.0, tz=timezone.utc)
                .isoformat()
                .replace("+00:00", "Z"),
                bid_open=bo,
                bid_high=bh,
                bid_low=bl,
                bid_close=bc,
                ask_open=ao,
                ask_high=ah,
                ask_low=al,
                ask_close=ac,
                bid_volume=bv,
                ask_volume=av,
                spread_open=spread_open,
                spread_close=spread_close,
                spread_status=status,
                source=group[0].source,
                anomalies=anomalies,
            )
        )
    return out
