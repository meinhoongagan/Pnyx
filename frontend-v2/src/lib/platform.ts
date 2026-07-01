export const isDesktop = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export interface AudioFrame {
  timestamp_secs: number
  pcm: number[]
}
