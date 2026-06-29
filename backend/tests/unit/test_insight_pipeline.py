"""Unit tests for the deterministic insight post-processing pipeline."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import List

import pytest

from app.services.insight_pipeline import (
    MAX_DISPLAY_SUGGESTIONS,
    _dedup_against_existing,
    _filter_low_value,
    _importance_score,
    _token_set,
    _validate_categories,
    clean_suggestions,
    rerank_accumulated,
)
from app.schemas.ai_participant import HostSuggestion


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make(
    event_type: str = "open_discussion",
    title: str = "Some topic",
    content: str = "There was a discussion about this important topic.",
    confidence: float = 0.8,
    source_excerpt: str | None = None,
    metadata: dict | None = None,
) -> HostSuggestion:
    return HostSuggestion(
        id=str(uuid.uuid4()),
        event_type=event_type,
        title=title,
        content=content,
        confidence=confidence,
        timestamp=datetime.utcnow().isoformat(),
        source_type="meeting_fact",
        source_excerpt=source_excerpt,
        metadata=metadata or {"priority": "medium"},
    )


# ---------------------------------------------------------------------------
# _token_set
# ---------------------------------------------------------------------------

def test_token_set_removes_stopwords():
    tokens = _token_set("the quick brown fox is fast")
    assert "the" not in tokens
    assert "is" not in tokens
    assert "quick" in tokens
    assert "fox" in tokens


def test_token_set_empty():
    assert _token_set("") == set()
    assert _token_set("the a an") == set()


# ---------------------------------------------------------------------------
# _dedup_against_existing — cross-type semantic dedup
# ---------------------------------------------------------------------------

def test_dedup_removes_near_duplicate_different_type():
    existing = [_make(
        event_type="decision_candidate",
        title="Activation funnel redesign",
        content="The team agreed to redesign the activation funnel to increase conversion rates.",
    )]
    new_item = _make(
        event_type="open_discussion",
        title="Redesign activation funnel",
        content="Redesign the activation funnel to increase conversion rates was discussed.",
    )
    result = _dedup_against_existing([new_item], existing)
    assert result == []


def test_dedup_keeps_distinct_item():
    existing = [_make(
        event_type="decision_candidate",
        title="Activation funnel",
        content="Redesign the activation funnel.",
    )]
    new_item = _make(
        event_type="risk_signal",
        title="Budget constraints",
        content="Q3 budget has been cut by 20 percent reducing headcount capacity.",
    )
    result = _dedup_against_existing([new_item], existing)
    assert len(result) == 1


def test_dedup_no_existing():
    new_items = [_make(), _make(title="Another", content="Something else about processes.")]
    result = _dedup_against_existing(new_items, [])
    assert len(result) == 2


def test_dedup_very_short_items_not_deduped():
    """Short items (< 4 content tokens) are passed through to avoid false positives."""
    existing = [_make(title="Go", content="Go ship it.")]
    new_item = _make(title="Go", content="Go ship it.")
    result = _dedup_against_existing([new_item], existing)
    # Both have < DEDUP_MIN_TOKENS content words after stopword removal; not deduped
    assert len(result) == 1


def test_dedup_keeps_second_when_first_already_in_existing():
    existing = [_make(title="X", content="The activation rate dropped from sixty to fifty percent.")]
    new_same = _make(title="Activation drop", content="Activation rate dropped from sixty to fifty percent this quarter.")
    new_diff = _make(title="Y", content="Roadmap planning session scheduled for next month.")
    result = _dedup_against_existing([new_same, new_diff], existing)
    assert len(result) == 1
    assert result[0].title == "Y"


# ---------------------------------------------------------------------------
# _filter_low_value — structural filter
# ---------------------------------------------------------------------------

def test_low_value_removes_pure_topic_label():
    bare_label = _make(
        title="Onboarding",
        content="Onboarding discussion.",
    )
    result = _filter_low_value([bare_label])
    assert result == []


def test_low_value_keeps_item_with_verb():
    item = _make(content="We decided to launch the feature next sprint.")
    result = _filter_low_value([item])
    assert len(result) == 1


def test_low_value_keeps_item_with_number():
    item = _make(content="Activation dropped to 58 percent this week.")
    result = _filter_low_value([item])
    assert len(result) == 1


def test_low_value_keeps_long_item_without_verb_or_number():
    # Combined title (2 words) + content must exceed 20 words to trigger length fallback
    long_content = (
        "Customer journey mapping strategic overview alignment stakeholder engagement "
        "positioning framework cross functional collaboration planning governance structure "
        "roadmap coordination"
    )
    item = _make(content=long_content)
    result = _filter_low_value([item])
    assert len(result) == 1  # 20+ combined words, kept despite no explicit verb/number


def test_low_value_removes_short_item_without_signals():
    item = _make(title="Strategy", content="Strategy overview.")
    result = _filter_low_value([item])
    assert result == []


# ---------------------------------------------------------------------------
# _validate_categories — decision downgrade
# ---------------------------------------------------------------------------

def test_validate_keeps_individual_decision_with_rationale():
    # An individual/unilateral decision with rationale is still a decision —
    # the rationale explains the driver so it shouldn't be demoted to open_discussion.
    decision = _make(
        event_type="decision_candidate",
        confidence=0.85,
        metadata={"priority": "high", "room_consensus": "individual", "rationale": "CEO decided alone"},
    )
    result = _validate_categories([decision])
    assert len(result) == 1
    assert result[0].event_type == "decision_candidate"


def test_validate_keeps_agreed_decision_without_rationale():
    # Unanimous agreement ("agreed") without explicit rationale is still a decision —
    # the model often skips rationale on obvious consensus moments.
    decision = _make(
        event_type="decision_candidate",
        confidence=0.85,
        metadata={"priority": "high", "room_consensus": "agreed", "rationale": ""},
    )
    result = _validate_categories([decision])
    assert result[0].event_type == "decision_candidate"


def test_validate_keeps_low_confidence_agreed_decision():
    # Low confidence + group agreement still = decision.
    # Multilingual transcripts often get lower confidence even on clear votes.
    decision = _make(
        event_type="decision_candidate",
        confidence=0.65,
        metadata={"priority": "high", "room_consensus": "agreed", "rationale": "Team consensus"},
    )
    result = _validate_categories([decision])
    assert result[0].event_type == "decision_candidate"


def test_validate_downgrades_contested_decision_without_rationale():
    # Only downgrade when explicitly contested AND no rationale — still being debated.
    decision = _make(
        event_type="decision_candidate",
        confidence=0.85,
        metadata={"priority": "high", "room_consensus": "contested", "rationale": ""},
    )
    result = _validate_categories([decision])
    assert result[0].event_type == "open_discussion"


def test_validate_downgrades_empty_consensus_without_rationale():
    # Empty consensus + no rationale = truly unclear, downgrade.
    decision = _make(
        event_type="decision_candidate",
        confidence=0.85,
        metadata={"priority": "high", "room_consensus": "", "rationale": ""},
    )
    result = _validate_categories([decision])
    assert result[0].event_type == "open_discussion"


def test_validate_keeps_valid_decision():
    decision = _make(
        event_type="decision_candidate",
        confidence=0.9,
        metadata={"priority": "high", "room_consensus": "agreed", "rationale": "Cost reduction target"},
    )
    result = _validate_categories([decision])
    assert result[0].event_type == "decision_candidate"


def test_validate_does_not_touch_non_decisions():
    risk = _make(event_type="risk_signal", confidence=0.5, metadata={"severity": "high"})
    result = _validate_categories([risk])
    assert result[0].event_type == "risk_signal"


# ---------------------------------------------------------------------------
# _importance_score
# ---------------------------------------------------------------------------

def test_importance_action_item_scores_highest():
    action = _make(event_type="follow_up_needed", confidence=0.9,
                   source_excerpt="I'll send the report by Friday",
                   metadata={"priority": "high", "why": "sprint planning"})
    discussion = _make(event_type="open_discussion", confidence=0.6)
    assert _importance_score(action) > _importance_score(discussion)


def test_importance_number_in_content_boosts_score():
    with_number = _make(content="Activation rate is 63 percent, down from 70.")
    without_number = _make(content="Activation rate declined significantly.")
    assert _importance_score(with_number) > _importance_score(without_number)


def test_importance_source_excerpt_boosts_score():
    with_quote = _make(source_excerpt="I'll finish by EOD tomorrow")
    without_quote = _make()
    assert _importance_score(with_quote) > _importance_score(without_quote)


def test_importance_high_severity_risk_boosts_score():
    high = _make(event_type="risk_signal", metadata={"severity": "high", "priority": "high"})
    low = _make(event_type="risk_signal", metadata={"severity": "low", "priority": "low"})
    assert _importance_score(high) > _importance_score(low)


# ---------------------------------------------------------------------------
# rerank_accumulated
# ---------------------------------------------------------------------------

def test_rerank_sorts_by_importance():
    low = _make(event_type="open_discussion", confidence=0.5)
    high = _make(event_type="decision_candidate", confidence=0.9,
                 metadata={"priority": "high", "room_consensus": "agreed", "rationale": "Budget"})
    result = rerank_accumulated([low, high])
    assert result[0].id == high.id


def test_rerank_truncates_to_max():
    items = [_make(content=f"This is item number {i} and it has enough words to pass the filter.")
             for i in range(15)]
    result = rerank_accumulated(items)
    assert len(result) == MAX_DISPLAY_SUGGESTIONS


def test_rerank_custom_max():
    items = [_make() for _ in range(10)]
    result = rerank_accumulated(items, max_count=3)
    assert len(result) == 3


def test_rerank_empty():
    assert rerank_accumulated([]) == []


# ---------------------------------------------------------------------------
# clean_suggestions — integration of all steps
# ---------------------------------------------------------------------------

def test_clean_removes_cross_type_dup():
    existing = [_make(
        event_type="decision_candidate",
        title="Launch new pricing",
        content="The team agreed to launch new pricing in Q3 to increase revenue.",
    )]
    new_dup = _make(
        event_type="ai_recommendation",
        title="New pricing launch",
        content="Launch new pricing in Q3 to increase revenue was recommended.",
    )
    new_distinct = _make(
        event_type="risk_signal",
        title="Hiring freeze risk",
        content="Hiring freeze will delay the engineering timeline by three months.",
    )
    result = clean_suggestions([new_dup, new_distinct], existing, [])
    ids = {r.id for r in result}
    assert new_dup.id not in ids
    assert new_distinct.id in ids


def test_clean_removes_low_value_and_bad_decision():
    low_value = _make(title="Status", content="Status update.")
    bad_decision = _make(
        event_type="decision_candidate",
        confidence=0.9,
        content="The decision was discussed in a meeting.",
        metadata={"priority": "high", "room_consensus": "individual", "rationale": ""},
    )
    good_risk = _make(
        event_type="risk_signal",
        content="The deployment pipeline is blocked and will delay launch by two weeks.",
        confidence=0.85,
    )
    result = clean_suggestions([low_value, bad_decision, good_risk], [], [])
    ids = {r.id for r in result}
    # Pure topic label is removed
    assert low_value.id not in ids
    # Substantive content passes low-value filter; invalid consensus is downgraded, not removed
    downgraded = [r for r in result if r.id == bad_decision.id]
    assert len(downgraded) == 1
    assert downgraded[0].event_type == "open_discussion"
    # Good risk passes through
    assert good_risk.id in ids


def test_clean_downgrades_decision_to_open_discussion():
    bad_decision = _make(
        event_type="decision_candidate",
        confidence=0.9,
        title="We should reconsider",
        content="The team was considering changing the roadmap direction for Q3.",
        metadata={"priority": "high", "room_consensus": "contested", "rationale": ""},
    )
    result = clean_suggestions([bad_decision], [], [])
    assert len(result) == 1
    assert result[0].event_type == "open_discussion"


def test_clean_empty_inputs():
    assert clean_suggestions([], [], []) == []
    result = clean_suggestions(
        [_make(content="We will implement automated testing across all services.")],
        [], []
    )
    assert len(result) == 1


def test_clean_deduplicates_against_pinned():
    pinned = [_make(
        event_type="follow_up_needed",
        title="Action for Alice",
        content="Alice will write automated tests for the payment service.",
    )]
    new_dup = _make(
        event_type="ai_recommendation",
        title="Write tests",
        content="Write automated tests for the payment service by Alice.",
    )
    result = clean_suggestions([new_dup], [], pinned)
    assert result == []
