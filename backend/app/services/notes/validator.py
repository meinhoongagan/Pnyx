"""
Pre-synthesis validation layer.

Validates extracted facts against transcript evidence before the synthesizer
ever sees them. Goal: zero hallucinated owners, zero invented dates.

Rules:
- Owner validation: if an owner name cannot be found anywhere in the transcript
  (case-insensitive), downgrade owner_confidence to 0 so the synthesizer renders
  it as [owner unconfirmed]. If owner_confidence was already 0 or owner is a
  speaker label (Speaker N), leave it unchanged.
- Date validation: strip due_date if the date string cannot be found verbatim in
  the transcript. ISO dates (2023-11-01) that were never spoken are always stripped.
- Neither validation modifies the fact list order or removes items — only clears
  unverifiable fields so the synthesizer has nothing to render.
"""
import logging
import re
from typing import Optional

from .models import EnrichedAction, EnrichedStructuredFacts

logger = logging.getLogger(__name__)

# Matches ISO calendar dates — these are never spoken aloud and always hallucinated
_ISO_DATE_RE = re.compile(r"\b20\d{2}-\d{2}-\d{2}\b")

# Matches "Speaker N" labels that are valid non-verified owners
_SPEAKER_LABEL_RE = re.compile(r"^speaker\s+\d+$", re.IGNORECASE)

# Role/title words that are never real person names — clear owner entirely when matched
_ROLE_TITLES: frozenset[str] = frozenset({
    "architect", "engineer", "developer", "manager", "pm", "cto", "ceo",
    "coo", "cpo", "vp", "lead", "director", "designer", "analyst",
    "product", "tech", "founder", "co-founder", "head", "senior", "junior",
    "staff", "owner", "admin", "ops", "devops", "qa", "tester", "scrum",
})


def _extract_speaker_names(transcript: str) -> set[str]:
    """
    Collect all names that appear in the transcript.

    Strategy: find words that are consistently Capitalized (not at sentence start),
    appear near attribution verbs ("said", "will", "mentioned", "confirmed", the
    speaker-label prefix "Speaker N:" context), or appear 2+ times as a standalone
    capitalized token. This is intentionally permissive — false negatives (keeping
    a correct name) are better than false positives (stripping a valid owner).
    """
    # Words capitalized mid-sentence (likely proper nouns / names)
    tokens = re.findall(r"(?<!\.\s)(?<!\?\s)(?<!\!\s)(?<!\n)(?<! )([A-Z][a-z]{2,})", transcript)
    # Also pull names that appear after speaker labels "Rahul: " or "Gagan:"
    colon_names = re.findall(r"^([A-Z][a-zA-Z]{2,}):", transcript, re.MULTILINE)
    all_names = {t.lower() for t in tokens} | {n.lower() for n in colon_names}
    return all_names


def _date_in_transcript(date_str: str, transcript: str) -> bool:
    """Return True if the date phrase appears verbatim (case-insensitive) in the transcript."""
    if not date_str:
        return False
    return date_str.lower() in transcript.lower()


def _validate_action(action: EnrichedAction, transcript_lower: str, known_names: set[str]) -> EnrichedAction:
    """
    Return a validated copy of an EnrichedAction.

    - Owner: if it's a real-name guess (not a speaker label) that doesn't appear
      in the transcript → set owner_confidence to 0 (renders as [owner unconfirmed]).
    - due_date: strip ISO dates always; strip other dates if not found in transcript.
    """
    owner = action.owner or ""
    owner_confidence = action.owner_confidence
    due_date = action.due_date

    if owner and not _SPEAKER_LABEL_RE.match(owner):
        # Role titles are never real person names — clear the owner field entirely
        if owner.strip().lower() in _ROLE_TITLES:
            logger.debug("[Validator] Owner '%s' is a role title, not a person — clearing", owner)
            owner = ""
            owner_confidence = 0.0
        # Non-role owners not found in transcript → unconfirmed
        elif owner_confidence >= 0.5:
            if owner.lower() not in known_names and owner.lower() not in transcript_lower:
                logger.debug("[Validator] Owner '%s' not found in transcript — downgrading confidence", owner)
                owner_confidence = 0.0

    # Date validation
    if due_date:
        if _ISO_DATE_RE.search(due_date):
            # ISO dates are never spoken — strip unconditionally
            logger.debug("[Validator] Stripping hallucinated ISO date: %s", due_date)
            due_date = None
        elif not _date_in_transcript(due_date, transcript_lower):
            logger.debug("[Validator] Date '%s' not found in transcript — stripping", due_date)
            due_date = None

    # Return a new dataclass instance only if something changed (avoids mutation)
    if owner == action.owner and owner_confidence == action.owner_confidence and due_date == action.due_date:
        return action

    from dataclasses import replace
    return replace(action, owner=owner, owner_confidence=owner_confidence, due_date=due_date)


def validate_facts(facts: EnrichedStructuredFacts, transcript: str) -> EnrichedStructuredFacts:
    """
    Validate extracted facts against the transcript before synthesis.

    Returns a new EnrichedStructuredFacts with:
    - Unverifiable owner names downgraded (owner_confidence = 0)
    - Unverifiable / hallucinated dates stripped (due_date = None)

    Does NOT remove action items — only clears invalid fields so the synthesizer
    renders them without the hallucinated data.
    """
    if not transcript:
        return facts

    transcript_lower = transcript.lower()
    known_names = _extract_speaker_names(transcript)

    validated_actions = [
        _validate_action(a, transcript_lower, known_names)
        for a in facts.actions
    ]

    changed = sum(
        1 for orig, val in zip(facts.actions, validated_actions)
        if orig is not val
    )
    if changed:
        logger.info("[Validator] Corrected %d action(s): cleared unverifiable owners/dates", changed)

    if changed == 0:
        return facts

    from dataclasses import replace
    updated = replace(facts, actions=validated_actions)

    # Mirror corrections into topic_facts so the topic-grouped render path stays clean
    if updated.topic_facts:
        from .models import TopicFacts
        corrected_by_task = {a.task: a for a in validated_actions}
        updated = replace(
            updated,
            topic_facts=[
                TopicFacts(
                    topic=tf.topic,
                    decisions=tf.decisions,
                    actions=[corrected_by_task.get(a.task, a) for a in tf.actions],
                    discussions=tf.discussions,
                    risks=tf.risks,
                    metrics=tf.metrics,
                )
                for tf in updated.topic_facts
            ],
        )

    return updated
