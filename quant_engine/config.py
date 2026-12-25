"""Configuration & calendar rules for XAUUSD Quant Engine V2.0."""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

INSTRUMENT = "XAUUSD"
DUKASCOPY_XAUUSD_POINT_DIVISOR = 1000.0
DUKASCOPY_BASE_URL = "https://datafeed.dukascopy.com/datafeed"

TIMEFRAMES: tuple[str, ...] = ("M1", "M5", "M15", "M30", "H1", "H4", "D1")
TIMEFRAME_SECONDS: dict[str, int] = {
    "M1": 60,
    "M5": 300,
    "M15": 900,
    "M30": 1800,
    "H1": 3600,
    "H4": 14400,
    "D1": 86400,
}

# Pilot window strictly capped to Jan–Mar 2024 until explicitly approved.
PILOT_MONTHS: tuple[tuple[int, int], ...] = (
    (2024, 1),
    (2024, 2),
    (2024, 3),
)

FULL_START_YEAR = 2016
FULL_END_YEAR = 2025

# Plausibility band for spot XAUUSD 2016–2025 (used strictly to flag corrupt rows, never to clamp/invent).
MIN_PLAUSIBLE_PRICE = 800.0
MAX_PLAUSIBLE_PRICE = 6500.0
ABNORMAL_SPREAD_THRESHOLD = 5.0  # USD/oz — tagged as anomaly, never dropped or altered


@dataclass(frozen=True)
class QuantEngineConfig:
    archive_root: Path
    manifest_db_path: Path
    audit_dir: Path
    raw_cache_dir: Path
    request_timeout_sec: float = 12.0
    max_retries: int = 2
    backoff_base_sec: float = 1.5
    user_agent: str = "NovexiaQuantResearch/2.0 (+historical-xauusd-audit)"
    stop_on_rate_limit: bool = True

    @staticmethod
    def from_env(base_dir: Path | None = None) -> "QuantEngineConfig":
        env_root = os.environ.get("NOVEXIA_QUANT_ARCHIVE_DIR", "").strip()
        root = Path(env_root) if env_root else (base_dir or Path.cwd() / "quant_archive")
        return QuantEngineConfig(
            archive_root=root,
            manifest_db_path=root / "metadata" / "quant_meta.sqlite",
            audit_dir=root / "audits",
            raw_cache_dir=root / "raw_cache",
        )


def partition_dir(archive_root: Path, year: int, month: int, timeframe: str) -> Path:
    """Canonical Hive-style partition layout: year=YYYY/month=MM/timeframe=TF/."""
    return (
        archive_root
        / "candles"
        / f"year={year:04d}"
        / f"month={month:02d}"
        / f"timeframe={timeframe}"
    )


def _us_dst_range_utc(year: int) -> tuple[datetime, datetime]:
    """US DST starts 2nd Sunday of March (07:00 UTC), ends 1st Sunday of November (06:00 UTC)."""
    march1 = datetime(year, 3, 1, tzinfo=timezone.utc)
    first_sun_mar = 1 + ((6 - march1.weekday()) % 7)
    dst_start = datetime(year, 3, first_sun_mar + 7, 7, 0, tzinfo=timezone.utc)

    nov1 = datetime(year, 11, 1, tzinfo=timezone.utc)
    first_sun_nov = 1 + ((6 - nov1.weekday()) % 7)
    dst_end = datetime(year, 11, first_sun_nov, 6, 0, tzinfo=timezone.utc)
    return dst_start, dst_end


def is_expected_xauusd_market_closed(dt_utc: datetime) -> bool:
    """DST-aware approximation of XAUUSD OTC spot session closures.

    - Closed on Christmas Day (Dec 25) and New Year's Day (Jan 1).
    - Closed Friday 21:00 UTC (DST) / 22:00 UTC (standard) through
      Sunday 22:00 UTC (DST) / 23:00 UTC (standard).
    - Daily rollover break (~1 hour: 21:00-22:00 UTC DST / 22:00-23:00 UTC std).
    """
    if (dt_utc.month == 12 and dt_utc.day == 25) or (dt_utc.month == 1 and dt_utc.day == 1):
        return True

    dst_start, dst_end = _us_dst_range_utc(dt_utc.year)
    in_dst = dst_start <= dt_utc < dst_end
    close_hour = 21 if in_dst else 22
    reopen_hour = 22 if in_dst else 23

    wd = dt_utc.weekday()  # Mon=0 .. Sun=6
    if wd == 5:  # Saturday
        return True
    if wd == 4 and dt_utc.hour >= close_hour:  # Friday post-close
        return True
    if wd == 6 and dt_utc.hour < reopen_hour:  # Sunday pre-open
        return True
    if wd in (0, 1, 2, 3) and dt_utc.hour == close_hour:  # Daily rollover pause
        return True
    return False
