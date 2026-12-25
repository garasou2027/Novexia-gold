"""Authentic Dukascopy LZMA `.bi5` binary decoders for XAUUSD M1 candles and ticks.

Formats (official Dukascopy big-endian binary specs):
- M1 Candles (`{BID|ASK}_candles_min_1.bi5`): 24-byte struct `>IIIIIf`
  (seconds_offset_from_day_utc, open_int, close_int, low_int, high_int, volume_float)
- Ticks (`{hour:02d}h_ticks.bi5`): 20-byte struct `>IIIff`
  (ms_offset_from_hour_utc, ask_int, bid_int, ask_vol_float, bid_vol_float)

XAUUSD point divisor = 1000.0 (3 decimal digits).
NEVER fabricates Bid from Ask or Ask from Bid. Missing side stays None.
"""

from __future__ import annotations

import lzma
import math
import struct
from dataclasses import dataclass
from datetime import datetime, timezone

from quant_engine.config import DUKASCOPY_XAUUSD_POINT_DIVISOR
from quant_engine.schema import M1BidAskCandle, SpreadStatus

CANDLE_STRUCT = struct.Struct(">IIIIIf")  # 24 bytes
TICK_STRUCT = struct.Struct(">IIIff")  # 20 bytes


@dataclass(frozen=True)
class SideM1Bar:
    timestamp_ms: int
    open: float
    high: float
    low: float
    close: float
    volume: float | None


def _ms_to_utc_iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def decode_m1_candles_bi5(
    raw_bytes: bytes,
    day_utc: datetime,
    divisor: float = DUKASCOPY_XAUUSD_POINT_DIVISOR,
) -> tuple[list[SideM1Bar], int]:
    """Decompresses a daily M1 `.bi5` file into UTC SideM1Bar records.

    Returns (bars, corrupted_record_count).
    """
    if not raw_bytes:
        return [], 0
    try:
        decompressed = lzma.decompress(raw_bytes)
    except lzma.LZMAError:
        return [], 1

    day_start_ms = int(
        datetime(day_utc.year, day_utc.month, day_utc.day, tzinfo=timezone.utc).timestamp() * 1000
    )
    corrupted = len(decompressed) % CANDLE_STRUCT.size
    count = len(decompressed) // CANDLE_STRUCT.size
    bars: list[SideM1Bar] = []

    for i in range(count):
        offset = i * CANDLE_STRUCT.size
        sec_delta, o_i, c_i, l_i, h_i, vol = CANDLE_STRUCT.unpack_from(decompressed, offset)
        o, c, l, h = o_i / divisor, c_i / divisor, l_i / divisor, h_i / divisor
        if not all(math.isfinite(x) and x > 0 for x in (o, c, l, h)):
            corrupted += 1
            continue
        clean_vol = float(vol) if math.isfinite(vol) and vol >= 0 else None
        bars.append(
            SideM1Bar(
                timestamp_ms=day_start_ms + int(sec_delta) * 1000,
                open=round(o, 5),
                high=round(h, 5),
                low=round(l, 5),
                close=round(c, 5),
                volume=round(clean_vol, 4) if clean_vol is not None else None,
            )
        )
    return bars, corrupted


def decode_ticks_bi5_to_m1(
    raw_bytes: bytes,
    hour_utc: datetime,
    divisor: float = DUKASCOPY_XAUUSD_POINT_DIVISOR,
) -> tuple[list[M1BidAskCandle], int]:
    """Decompresses an hourly tick `.bi5` file and aggregates authentic Bid & Ask M1 OHLC."""
    if not raw_bytes:
        return [], 0
    try:
        decompressed = lzma.decompress(raw_bytes)
    except lzma.LZMAError:
        return [], 1

    hour_start_ms = int(
        datetime(
            hour_utc.year, hour_utc.month, hour_utc.day, hour_utc.hour, tzinfo=timezone.utc
        ).timestamp()
        * 1000
    )
    corrupted = len(decompressed) % TICK_STRUCT.size
    count = len(decompressed) // TICK_STRUCT.size
    buckets: dict[int, dict[str, list[float]]] = {}

    for i in range(count):
        ms_delta, ask_i, bid_i, ask_vol, bid_vol = TICK_STRUCT.unpack_from(
            decompressed, i * TICK_STRUCT.size
        )
        ts_ms = hour_start_ms + int(ms_delta)
        minute_ms = (ts_ms // 60_000) * 60_000
        ask = ask_i / divisor if ask_i > 0 else None
        bid = bid_i / divisor if bid_i > 0 else None
        if ask is None and bid is None:
            corrupted += 1
            continue
        b = buckets.setdefault(minute_ms, {"bid": [], "ask": [], "bvol": [0.0], "avol": [0.0]})
        if bid is not None and math.isfinite(bid):
            b["bid"].append(bid)
            if math.isfinite(bid_vol) and bid_vol >= 0:
                b["bvol"][0] += float(bid_vol)
        if ask is not None and math.isfinite(ask):
            b["ask"].append(ask)
            if math.isfinite(ask_vol) and ask_vol >= 0:
                b["avol"][0] += float(ask_vol)

    out: list[M1BidAskCandle] = []
    for minute_ms in sorted(buckets.keys()):
        b = buckets[minute_ms]
        bid_list, ask_list = b["bid"], b["ask"]
        has_bid, has_ask = len(bid_list) > 0, len(ask_list) > 0
        bo, bh, bl, bc = (
            (round(bid_list[0], 5), round(max(bid_list), 5), round(min(bid_list), 5), round(bid_list[-1], 5))
            if has_bid
            else (None, None, None, None)
        )
        ao, ah, al, ac = (
            (round(ask_list[0], 5), round(max(ask_list), 5), round(min(ask_list), 5), round(ask_list[-1], 5))
            if has_ask
            else (None, None, None, None)
        )
        spread_open = round(ao - bo, 5) if (ao is not None and bo is not None) else None
        spread_close = round(ac - bc, 5) if (ac is not None and bc is not None) else None
        status: SpreadStatus = (
            "AVAILABLE"
            if (has_bid and has_ask)
            else "UNAVAILABLE_NO_ASK"
            if has_bid
            else "UNAVAILABLE_NO_BID"
            if has_ask
            else "UNAVAILABLE_BOTH"
        )
        out.append(
            M1BidAskCandle(
                timestamp_ms=minute_ms,
                timestamp_utc=_ms_to_utc_iso(minute_ms),
                bid_open=bo,
                bid_high=bh,
                bid_low=bl,
                bid_close=bc,
                ask_open=ao,
                ask_high=ah,
                ask_low=al,
                ask_close=ac,
                bid_volume=round(b["bvol"][0], 4) if has_bid else None,
                ask_volume=round(b["avol"][0], 4) if has_ask else None,
                spread_open=spread_open,
                spread_close=spread_close,
                spread_status=status,
                source="dukascopy_bi5_ticks",
            )
        )
    return out, corrupted


def merge_bid_ask_m1_bars(
    bid_bars: list[SideM1Bar],
    ask_bars: list[SideM1Bar],
) -> list[M1BidAskCandle]:
    """Joins authentic Bid and Ask M1 bars on exact UTC timestamp_ms without fabricating missing sides."""
    bid_map = {b.timestamp_ms: b for b in bid_bars}
    ask_map = {a.timestamp_ms: a for a in ask_bars}
    all_ts = sorted(set(bid_map.keys()) | set(ask_map.keys()))

    merged: list[M1BidAskCandle] = []
    for ts in all_ts:
        b = bid_map.get(ts)
        a = ask_map.get(ts)
        if b is not None and a is not None:
            status: SpreadStatus = "AVAILABLE"
            spread_open = round(a.open - b.open, 5)
            spread_close = round(a.close - b.close, 5)
        elif b is not None:
            status = "UNAVAILABLE_NO_ASK"
            spread_open = None
            spread_close = None
        elif a is not None:
            status = "UNAVAILABLE_NO_BID"
            spread_open = None
            spread_close = None
        else:
            continue

        merged.append(
            M1BidAskCandle(
                timestamp_ms=ts,
                timestamp_utc=_ms_to_utc_iso(ts),
                bid_open=b.open if b else None,
                bid_high=b.high if b else None,
                bid_low=b.low if b else None,
                bid_close=b.close if b else None,
                ask_open=a.open if a else None,
                ask_high=a.high if a else None,
                ask_low=a.low if a else None,
                ask_close=a.close if a else None,
                bid_volume=b.volume if b else None,
                ask_volume=a.volume if a else None,
                spread_open=spread_open,
                spread_close=spread_close,
                spread_status=status,
                source="dukascopy_bi5_m1",
            )
        )
    return merged
