"""
Pnyx notes quality pipeline.

Two entry paths → one synthesis stage:
  Path A: AI Participant was active → load EnrichedStructuredFacts from ai_host_state
  Path B: No AI Participant        → topic segment → 6 parallel extraction passes
Both paths call synthesizer.synthesize_notes() to write final notes JSON.
"""
