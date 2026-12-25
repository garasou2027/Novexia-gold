"""Read-only QuantToGeminiPayloadV2 builder, validator, and anti-hallucination guard.

Ensures strict separation of duties:
- Quant Engine computes ALL prices, indicators, spreads, historical stats, and decisions.
- Gemini ONLY explains/synthesizes these verified JSON facts.
- Gemini can NEVER alter direction (`BUY | SELL | WAIT`), invent prices, or state unvalidated probabilities.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Literal

from quant_engine.config import INSTRUMENT
from quant_engine.schema import QuantToGeminiPayloadV2

SCHEMA_VERSION = "2.0.0"

ALLOWED_MODES = ("LIVE", "HISTORICAL_RESEARCH")
ALLOWED_DIRECTIONS = ("BUY", "SELL", "WAIT")

GEMINI_EXPLANATION_SCHEMA_V2: dict[str, Any] = {
    "type": "object",
    "properties": {
        "schema_version": {"type": "string", "const": SCHEMA_VERSION},
        "market_context": {"type": "string"},
        "indicator_summary": {"type": "string"},
        "structure_summary": {"type": "string"},
        "historical_context_summary": {"type": "string"},
        "macro_and_volatility_risk": {"type": "string"},
        "risk_and_invalidation": {"type": "string"},
        "data_limitations_acknowledged": {
            "type": "array",
            "items": {"type": "string"},
        },
        "conclusion_direction": {"type": "string", "enum": list(ALLOWED_DIRECTIONS)},
    },
    "required": [
        "schema_version",
        "market_context",
        "indicator_summary",
        "structure_summary",
        "historical_context_summary",
        "macro_and_volatility_risk",
        "risk_and_invalidation",
        "data_limitations_acknowledged",
        "conclusion_direction",
    ],
}


def build_quant_to_gemini_payload(
    *,
    mode: Literal["LIVE", "HISTORICAL_RESEARCH"],
    data_status: str,
    utc_timestamp: str | None,
    algiers_timestamp: str | None,
    computed_indicators: dict[str, Any],
    market_structure: dict[str, Any],
    historical_context: dict[str, Any],
    macro_context: dict[str, Any],
    direction: Literal["BUY", "SELL", "WAIT"],
    entry_price: float | None,
    stop_loss: float | None,
    tp1: float | None,
    tp2: float | None,
    tp3: float | None,
    raw_score: float | None,
    calibrated_probability: float | None,
    spread: float | None,
    spread_status: str,
    protection_gate_status: str,
    missing_data_notes: list[str] | None = None,
) -> QuantToGeminiPayloadV2:
    """Constructs an immutable, strictly provenance-tagged payload for Gemini."""
    if mode not in ALLOWED_MODES:
        raise ValueError(f"Invalid mode: {mode}")
    if direction not in ALLOWED_DIRECTIONS:
        raise ValueError(f"Invalid direction: {direction}")

    notes = list(missing_data_notes or [])
    if mode == "HISTORICAL_RESEARCH":
        notes.append("HISTORICAL_RESEARCH mode: MUST NOT be presented as a live trading signal.")
    if spread is None:
        notes.append(f"Real Bid/Ask spread unavailable ({spread_status}). Gemini must NOT invent a spread.")
    if calibrated_probability is None:
        notes.append("Calibrated win probability unavailable/withheld. Gemini must NOT cite any win rate %.")

    # Force price fields to None whenever direction is WAIT
    clean_entry = None if direction == "WAIT" else entry_price
    clean_sl = None if direction == "WAIT" else stop_loss
    clean_tp1 = None if direction == "WAIT" else tp1
    clean_tp2 = None if direction == "WAIT" else tp2
    clean_tp3 = None if direction == "WAIT" else tp3

    return QuantToGeminiPayloadV2(
        schema_version=SCHEMA_VERSION,
        provenance={
            "instrument": INSTRUMENT,
            "mode": mode,
            "data_status": data_status,
            "utc_timestamp": utc_timestamp or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "algiers_timestamp": algiers_timestamp,
            "spread": spread,
            "spread_status": spread_status,
            "is_live_signal_eligible": mode == "LIVE" and data_status == "LIVE" and protection_gate_status == "OK",
        },
        computed_indicators=dict(computed_indicators),
        market_structure=dict(market_structure),
        historical_context=dict(historical_context),
        macro_context=dict(macro_context),
        risk_and_decision={
            "direction": direction,
            "entry_price": clean_entry,
            "stop_loss": clean_sl,
            "tp1": clean_tp1,
            "tp2": clean_tp2,
            "tp3": clean_tp3,
            "raw_score": raw_score,
            "calibrated_probability": calibrated_probability,
            "protection_gate_status": protection_gate_status,
        },
        missing_data_notes=notes,
    )


def verify_gemini_response_grounding(
    payload: QuantToGeminiPayloadV2,
    gemini_response: dict[str, Any],
) -> tuple[bool, list[str]]:
    """Checks that Gemini respected direction sovereignty and did not invent probabilities."""
    violations: list[str] = []
    expected_dir = payload.risk_and_decision["direction"]
    actual_dir = gemini_response.get("conclusion_direction")
    if actual_dir != expected_dir:
        violations.append(
            f"Direction override blocked: Gemini returned {actual_dir!r}, engine locked {expected_dir!r}."
        )

    all_prose = " ".join(
        str(gemini_response.get(k, ""))
        for k in (
            "market_context",
            "indicator_summary",
            "structure_summary",
            "historical_context_summary",
            "macro_and_volatility_risk",
            "risk_and_invalidation",
        )
    )

    if payload.risk_and_decision["calibrated_probability"] is None:
        if re.search(r"\b\d{1,3}(?:\.\d+)?%\s*(?:win|probab|chance|success|réussite|gain)", all_prose, re.I):
            violations.append("Unvalidated win-probability percentage cited while calibrated_probability is null.")

    if payload.provenance["mode"] == "HISTORICAL_RESEARCH":
        if re.search(r"\b(?:buy now|sell now|enter live|ouvrez un trade)\b", all_prose, re.I):
            violations.append("Live trade instruction detected inside HISTORICAL_RESEARCH mode.")

    return len(violations) == 0, violations
