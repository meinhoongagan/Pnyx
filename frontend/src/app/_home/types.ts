// Types extracted from page.tsx (Phase 0 / F1, step 1 — behavior-preserving).
// These were module-local interfaces in page.tsx; moved here verbatim and
// exported so page.tsx can import them. No shape changes.

export interface ModelConfig {
  provider: 'ollama' | 'groq' | 'claude' | 'openrouter' | 'gemini' | 'openai';
  model: string;
  whisperModel: string;
}

export type SummaryStatus =
  | 'idle'
  | 'processing'
  | 'summarizing'
  | 'regenerating'
  | 'completed'
  | 'error';

export interface OllamaModel {
  name: string;
  id: string;
  size: string;
  modified: string;
}

export interface StreamingHealthPayload {
  session_id: string;
  active_connections: number;
  runtime?: {
    reconnect_storm_detected?: boolean;
    recent_resume_events_count?: number;
    dropped_audio_chunks?: number;
    queue_depth?: number;
    max_audio_queue_depth?: number;
    backpressure_close_triggered?: boolean;
    last_warning?: string | null;
    alert_counts?: Record<string, number>;
    alert_history?: Array<{
      type: string;
      severity: string;
      message: string;
      timestamp: string;
    }>;
  };
  manager_stats?: {
    stable_segments?: number;
    volatile_segments?: number;
    semantic_drift_events?: number;
    correction_events?: number;
    alignment_merges?: number;
    alignment_fallbacks?: number;
  };
}

export interface AIGuardrailAlert {
  id: string;
  reason: 'agenda_deviation' | 'no_decision' | 'unresolved_question' | 'missing_context_or_repeat';
  insight: string;
  confidence: number;
  timestamp: string;
  updated_at?: string;
}

export interface AIHostSuggestion {
  id: string;
  event_type: string;
  title: string;
  content: string;
  confidence: number;
  timestamp: string;
  status?: string;
  source_excerpt?: string;
  metadata?: Record<string, unknown>;
}

export interface AIHostIntervention {
  id: string;
  event_type: string;
  headline: string;
  body: string;
  priority: 'low' | 'medium' | 'high';
  confidence: number;
  timestamp: string;
  linked_suggestion_id?: string;
}

export interface ManualMeetingContext {
  calendar_event_id?: string;
  goal: string;
  agenda_text: string;
  participants: string[];
}

export interface AIHostStyleItem {
  id: string;
  name: string;
  source: 'system' | 'user';
  read_only: boolean;
  is_default: boolean;
  is_active: boolean;
  skill_markdown: string;
}

export interface AIHostStylesPayload {
  styles: AIHostStyleItem[];
  default_style_id: string;
}

export interface BehaviorCategory {
  id: string;
  icon: string;
  label: string;
  display_hint: string;
  confidence_threshold: number;
}

export interface BehaviorSpecPayload {
  name: string;
  summary_visibility: string;
  suppressed_categories: string[];
  output_categories: Array<{
    id: string;
    icon: string;
    label: string;
    description: string;
    display_hint: string;
    priority_default: string;
  }>;
}
