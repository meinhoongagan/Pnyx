"""
Path B Stage 1: Topic segmentation.

Splits the transcript into topic-based segments so the 6 extraction passes
(extractor.py) can work per-topic rather than scanning one enormous blob.
Uses a cheap/fast model. Falls back to a single segment if the transcript
is short or the model fails.
"""
import json
import logging
import os
import re
from typing import List

from .models import TopicSegment

logger = logging.getLogger(__name__)

_SHORT_TRANSCRIPT_CHARS = 3000  # below this → single segment, skip LLM call

_SEGMENTATION_PROMPT = """\
You are segmenting a meeting transcript into distinct topic blocks.

Transcript:
\"\"\"
{transcript}
\"\"\"

Identify 3–8 distinct topics discussed. For each topic return:
- topic: short name (5 words max)
- start_phrase: first few words that appear in the transcript where this topic begins
- end_phrase: last few words that appear in the transcript where this topic ends

Return ONLY valid JSON array, no markdown:
[
  {{"topic": "...", "start_phrase": "...", "end_phrase": "..."}},
  ...
]

Rules:
- Topics must be in order they appear in the transcript.
- start_phrase and end_phrase must be exact substrings from the transcript.
- If the meeting is one long topic, return a single item.
"""


async def segment_transcript_by_topic(
    transcript: str,
    llm_generate_fn,
) -> List[TopicSegment]:
    """
    Split transcript into topic segments.

    llm_generate_fn: async callable(prompt: str) -> str  (cheap model — Haiku / Flash)
    """
    transcript = (transcript or "").strip()
    if not transcript:
        return []

    if len(transcript) <= _SHORT_TRANSCRIPT_CHARS:
        logger.info("[Segmenter] Short transcript (%d chars) → single segment", len(transcript))
        return [TopicSegment(topic="Full Meeting", text=transcript, start_char=0, end_char=len(transcript))]

    prompt = _SEGMENTATION_PROMPT.format(transcript=transcript[:12000])  # cap for token budget
    try:
        raw = await llm_generate_fn(prompt)
        raw = raw.strip()
        # Strip markdown fences if present
        if raw.startswith("```"):
            raw = re.sub(r"^```[a-z]*\n?", "", raw)
            raw = re.sub(r"\n?```$", "", raw)
        segments_meta = json.loads(raw)
    except Exception as e:
        logger.warning("[Segmenter] Segmentation failed (%s) → single segment fallback", e)
        return [TopicSegment(topic="Full Meeting", text=transcript, start_char=0, end_char=len(transcript))]

    segments: List[TopicSegment] = []
    prev_end = 0

    for item in segments_meta:
        topic = (item.get("topic") or "Topic").strip()
        start_phrase = (item.get("start_phrase") or "").strip()
        end_phrase = (item.get("end_phrase") or "").strip()

        # Find start
        start_char = transcript.find(start_phrase, prev_end) if start_phrase else prev_end
        if start_char == -1:
            start_char = prev_end

        # Find end
        end_char = transcript.find(end_phrase, start_char) if end_phrase else -1
        if end_char == -1:
            end_char = len(transcript)
        else:
            end_char += len(end_phrase)

        seg_text = transcript[start_char:end_char].strip()
        if seg_text:
            segments.append(TopicSegment(
                topic=topic,
                text=seg_text,
                start_char=start_char,
                end_char=end_char,
            ))
        prev_end = end_char

    if not segments:
        return [TopicSegment(topic="Full Meeting", text=transcript, start_char=0, end_char=len(transcript))]

    # Ensure no transcript content is orphaned after the last segment
    last_end = segments[-1].end_char
    tail = transcript[last_end:].strip()
    if tail:
        segments[-1] = TopicSegment(
            topic=segments[-1].topic,
            text=segments[-1].text + " " + tail,
            start_char=segments[-1].start_char,
            end_char=len(transcript),
        )

    logger.info("[Segmenter] %d topic segments from %d chars", len(segments), len(transcript))
    return segments
