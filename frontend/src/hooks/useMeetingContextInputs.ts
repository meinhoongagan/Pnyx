import { useState } from 'react';

/**
 * Manual meeting-context input state (goal / agenda / participants) plus the
 * apply status. Extracted from page.tsx (Phase 0 / F1, step 4).
 *
 * Behavior-preserving: only the `useState` declarations are relocated; the
 * effects/handlers that use them stay in page.tsx and use the destructured
 * values/setters unchanged. Called once at the same position to preserve hook
 * order.
 */
export function useMeetingContextInputs() {
  const [meetingGoalInput, setMeetingGoalInput] = useState('');
  const [meetingAgendaInput, setMeetingAgendaInput] = useState('');
  const [meetingParticipantsInput, setMeetingParticipantsInput] = useState('');
  const [contextAppliedStatus, setContextAppliedStatus] =
    useState<'idle' | 'applying' | 'applied' | 'failed'>('idle');

  return {
    meetingGoalInput, setMeetingGoalInput,
    meetingAgendaInput, setMeetingAgendaInput,
    meetingParticipantsInput, setMeetingParticipantsInput,
    contextAppliedStatus, setContextAppliedStatus,
  };
}
