import { createFileRoute } from '@tanstack/react-router'
import { OverlayWidget } from '@/components/overlay/OverlayWidget'

export const Route = createFileRoute('/overlay')({
  component: OverlayWidget,
})
