import { createFileRoute } from '@tanstack/react-router'
import { RecordingPage } from '@/components/recording/RecordingPage'

export const Route = createFileRoute('/recording')({
  component: RecordingPage,
})
