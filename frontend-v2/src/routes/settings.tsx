import { createFileRoute, redirect } from '@tanstack/react-router'

// Settings is now a modal. This route redirects home so old links don't 404.
export const Route = createFileRoute('/settings')({
  beforeLoad: () => { throw redirect({ to: '/' }) },
  component: () => null,
})
