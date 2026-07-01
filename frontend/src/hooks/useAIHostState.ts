import { useState } from 'react';
import type { AIHostIntervention, AIHostSuggestion } from '@/app/_home/types';

export type PastInsight = {
  type: 'discussion' | 'action' | 'decision';
  id?: string;
  text: string;
  title?: string;
  eventType?: string;
  timestamp: number;
};

/**
 * AI Participant ("host") live state: the active intervention, the suggestion
 * queue, the rolling state-delta, pinned suggestions, and the past-insights
 * log. Extracted from page.tsx (Phase 0 / F1, step 2).
 *
 * Behavior-preserving: only the `useState` declarations are relocated. All
 * effects and handlers that drive this state remain in page.tsx and use the
 * destructured values/setters unchanged. Called once at the same position so
 * React hook order is preserved.
 */
export function useAIHostState() {
  const [activeHostIntervention, setActiveHostIntervention] = useState<AIHostIntervention | null>(null);
  const [hostSuggestionQueue, setHostSuggestionQueue] = useState<AIHostSuggestion[]>([]);
  const [hostStateDelta, setHostStateDelta] = useState<Record<string, unknown> | null>(null);
  const [pinnedHostSuggestions, setPinnedHostSuggestions] = useState<AIHostSuggestion[]>([]);
  const [pastInsights, setPastInsights] = useState<PastInsight[]>([]);

  return {
    activeHostIntervention, setActiveHostIntervention,
    hostSuggestionQueue, setHostSuggestionQueue,
    hostStateDelta, setHostStateDelta,
    pinnedHostSuggestions, setPinnedHostSuggestions,
    pastInsights, setPastInsights,
  };
}
