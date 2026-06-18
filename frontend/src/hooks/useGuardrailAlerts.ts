import { useState } from 'react';
import type { AIGuardrailAlert } from '@/app/_home/types';

/**
 * Guardrail-alert UI state, extracted from page.tsx (Phase 0 / F1, step 3).
 *
 * Behavior-preserving: this only relocates the three `useState` declarations.
 * Effects and handlers that read/write these stay in page.tsx and continue to
 * use the destructured values/setters unchanged. The hook is called once,
 * unconditionally, at the same position the useStates occupied, so React hook
 * order is preserved.
 */
export function useGuardrailAlerts() {
  const [activeGuardrailAlert, setActiveGuardrailAlert] = useState<AIGuardrailAlert | null>(null);
  const [guardrailAlertHistory, setGuardrailAlertHistory] = useState<AIGuardrailAlert[]>([]);
  const [showGuardrailHistory, setShowGuardrailHistory] = useState(false);

  return {
    activeGuardrailAlert,
    setActiveGuardrailAlert,
    guardrailAlertHistory,
    setGuardrailAlertHistory,
    showGuardrailHistory,
    setShowGuardrailHistory,
  };
}
