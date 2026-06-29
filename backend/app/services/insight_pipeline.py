"""
Deterministic post-processing pipeline for AI host suggestions.

Runs synchronously after the LLM tool-call cycle and before emission.
No new LLM calls — all decisions are rule-based and fast.
"""
from __future__ import annotations

import re
import unicodedata
from typing import List, Set

try:
    from ..schemas.ai_participant import HostSuggestion
except ImportError:
    from schemas.ai_participant import HostSuggestion  # type: ignore[no-redef]


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

# Regex that matches content containing at least one action/state verb.
# Explicit list only — no wildcard \w+ing/\w+ed to avoid matching nouns
# like "onboarding", "marketing", "training" which are gerund-nouns, not verbs.
_VERB_RE = re.compile(
    r"\b("
    r"is|are|was|were|will|would|should|can|could|has|have|had|"
    r"decided|agreed|approved|rejected|committed|scheduled|delayed|"
    r"blocked|raised|needs|requires|identified|noted|discussed|"
    r"reviewing|implementing|deploying|fixing|building|shipping|launching|"
    r"migrating|updating|changing|adding|removing|increasing|decreasing|"
    r"improving|reducing|targeting|achieving|completing|addressing|"
    r"resolving|enabling|defining|establishing|allocating|"
    r"dropped|fell|rose|grew|cut|hired|fired|promoted|merged|acquired|"
    r"approved|confirmed|denied|cancelled|postponed|prioritised|prioritized"
    r")\b",
    re.IGNORECASE,
)
_NUMBER_RE = re.compile(r"\d")
_QUOTE_RE = re.compile(r'["“”‘’]')

# Minimum Szymkiewicz–Simpson coefficient to call two items duplicates.
_DEDUP_THRESHOLD = 0.65
# Don't attempt overlap dedup on very short items (high false-positive risk).
_DEDUP_MIN_TOKENS = 4

# Base importance by event type, before confidence adjustments.
_BASE_IMPORTANCE: dict[str, int] = {
    "follow_up_needed": 85,
    "decision_candidate": 80,
    "risk_signal": 70,
    "ai_insight": 50,
    "ai_recommendation": 45,
    "open_discussion": 40,
}
_DEFAULT_BASE_IMPORTANCE = 40

# room_consensus values that make a "decision" really an open discussion.
_WEAK_CONSENSUS: frozenset[str] = frozenset({"individual", "contested", ""})

# Maximum displayed suggestions in the accumulated buffer.
# Kept deliberately low — ranking should surface only the top insights,
# and a smaller cap forces aggressive dedup of near-duplicates.
MAX_DISPLAY_SUGGESTIONS = 5

_STOPWORDS: frozenset[str] = frozenset({
    "a", "an", "the", "and", "or", "but", "in", "on", "at", "to",
    "for", "of", "with", "by", "from", "is", "are", "was", "were",
    "be", "been", "being", "have", "has", "had", "do", "does", "did",
    "this", "that", "these", "those", "it", "its", "we", "our", "they",
    "their", "he", "she", "i", "you", "not", "no", "so", "if", "as",
    "about", "will", "would", "can", "could", "should", "may", "might",
    "what", "which", "who", "when", "where", "how", "why",
})


# ---------------------------------------------------------------------------
# Text helpers
# ---------------------------------------------------------------------------

def _normalize(text: str) -> str:
    """Lowercase, strip accents, collapse whitespace, strip punctuation."""
    text = unicodedata.normalize("NFKD", text or "")
    text = text.encode("ascii", "ignore").decode()
    text = re.sub(r"[^\w\s]", " ", text.lower())
    return " ".join(text.split())


def _token_set(text: str) -> Set[str]:
    """Content-word token set for overlap similarity."""
    return {t for t in _normalize(text).split() if t not in _STOPWORDS and len(t) > 1}


def _szymkiewicz_simpson(a: Set[str], b: Set[str]) -> float:
    """Overlap coefficient: |A∩B| / min(|A|, |B|). 1.0 = subset."""
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def _has_substance(text: str) -> bool:
    """True when text contains at least one structural substance signal."""
    return bool(
        _VERB_RE.search(text)
        or _NUMBER_RE.search(text)
        or _QUOTE_RE.search(text)
    )


# ---------------------------------------------------------------------------
# Pipeline steps (each is a pure function — testable independently)
# ---------------------------------------------------------------------------

def _dedup_against_existing(
    new: List[HostSuggestion],
    existing: List[HostSuggestion],
) -> List[HostSuggestion]:
    """Drop new items whose content significantly overlaps with any existing item.

    Cross-type: two items about the same concept but tagged differently
    (e.g. one decision_candidate and one open_discussion) are collapsed here.
    """
    if not existing:
        return list(new)

    existing_tokens = [
        _token_set(f"{s.title} {s.content}") for s in existing
    ]

    kept: List[HostSuggestion] = []
    for suggestion in new:
        candidate = _token_set(f"{suggestion.title} {suggestion.content}")
        if len(candidate) < _DEDUP_MIN_TOKENS:
            kept.append(suggestion)
            continue
        is_dup = any(
            _szymkiewicz_simpson(candidate, ex) >= _DEDUP_THRESHOLD
            for ex in existing_tokens
            if len(ex) >= _DEDUP_MIN_TOKENS
        )
        if not is_dup:
            kept.append(suggestion)

    return kept


def _filter_low_value(suggestions: List[HostSuggestion]) -> List[HostSuggestion]:
    """Drop suggestions that are bare topic labels with no informational content.

    An item is low-value if its combined title+content has no substance signal
    (verb, number, or quote) AND is under 20 words. The word-count fallback
    preserves long descriptive items even when they lack the exact signal patterns.
    """
    kept: List[HostSuggestion] = []
    for s in suggestions:
        combined = f"{s.title} {s.content}"
        if _has_substance(combined) or len(combined.split()) >= 20:
            kept.append(s)
    return kept


# Regex: content contains a concrete metric (number + % or number + unit)
# e.g. "7.8%", "430ms", "18k", "$0.9"
_METRIC_RE = re.compile(r"\d+\.?\d*\s*(%|ms|k\b|M\b|\$|rs\.?|₹|x\b)", re.IGNORECASE)


def _validate_categories(suggestions: List[HostSuggestion]) -> List[HostSuggestion]:
    """Fix category errors that the LLM frequently makes.

    Two rules:
    1. decision_candidate without consensus/rationale/confidence → open_discussion
    2. open_discussion or risk_signal whose content is a numeric metric → ai_insight
       (a metric reading is not a question or a risk by itself)
    """
    result: List[HostSuggestion] = []
    for s in suggestions:
        combined = f"{s.title} {s.content}"

        # Rule 2: metric pattern overrides discussion/risk categorisation
        if s.event_type in ("open_discussion", "risk_signal") and _METRIC_RE.search(combined):
            result.append(s.model_copy(update={"event_type": "ai_insight"}))
            continue

        if s.event_type != "decision_candidate":
            result.append(s)
            continue

        # Rule 1: decision needs evidence
        # Downgrade only when consensus is explicitly weak (contested/individual) AND
        # there is no rationale. A rationale alone keeps it as a decision — the model
        # often assigns lower confidence to multilingual transcripts even when the
        # agreement is clear ("all agree", "sab agree", unanimous vote).
        meta = s.metadata or {}
        consensus = (meta.get("room_consensus") or "").strip().lower()
        rationale = (meta.get("rationale") or "").strip()

        weak_consensus = consensus in _WEAK_CONSENSUS
        needs_downgrade = weak_consensus and not rationale

        if needs_downgrade:
            result.append(s.model_copy(update={"event_type": "open_discussion"}))
        else:
            result.append(s)

    return result


def _importance_score(s: HostSuggestion) -> int:
    """Heuristic importance score 0–100 for ranking."""
    score = _BASE_IMPORTANCE.get(s.event_type, _DEFAULT_BASE_IMPORTANCE)

    conf = s.confidence or 0.0
    if conf >= 0.9:
        score += 10
    elif conf >= 0.75:
        score += 5
    elif conf < 0.6:
        score -= 15

    combined = f"{s.title} {s.content}"
    if _NUMBER_RE.search(combined):
        score += 8    # contains a metric or count
    if s.source_excerpt:
        score += 5    # grounded in a transcript quote
    if len(combined.split()) >= 30:
        score += 4    # substantive length

    meta = s.metadata or {}
    if meta.get("rationale") or meta.get("why") or meta.get("stakes"):
        score += 5    # has causal chain
    if meta.get("severity") in ("high", "critical"):
        score += 8    # elevated risk

    return max(0, min(100, score))


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------

def clean_suggestions(
    new_suggestions: List[HostSuggestion],
    existing_suggestions: List[HostSuggestion],
    existing_pinned: List[HostSuggestion],
) -> List[HostSuggestion]:
    """Filter a single cycle's new suggestions before they are added to the buffer.

    Three deterministic steps (no LLM calls):
    1. Cross-type semantic dedup against all existing items
    2. Low-value structural filter (removes topic labels)
    3. Category validation (decision→discussion when evidence is weak)

    Returns the cleaned list. Does not modify the input lists.
    """
    all_existing = existing_suggestions + existing_pinned
    cleaned = _dedup_against_existing(new_suggestions, all_existing)
    cleaned = _filter_low_value(cleaned)
    cleaned = _validate_categories(cleaned)
    return cleaned


def rerank_accumulated(
    suggestions: List[HostSuggestion],
    max_count: int = MAX_DISPLAY_SUGGESTIONS,
) -> List[HostSuggestion]:
    """Sort the full accumulated buffer by importance and keep the top N.

    Call this after appending new items so the display list always shows
    the highest-value insights, enabling effective retraction of weaker items.
    """
    return sorted(suggestions, key=_importance_score, reverse=True)[:max_count]
