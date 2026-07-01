import { createContext, useContext, useState, type ReactNode } from 'react'

interface SettingsContextValue {
  open: boolean
  openSettings: (tab?: string) => void
  closeSettings: () => void
  activeTab: string
  setActiveTab: (tab: string) => void
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('Audio')

  function openSettings(tab?: string) {
    if (tab) setActiveTab(tab)
    setOpen(true)
  }

  function closeSettings() {
    setOpen(false)
  }

  return (
    <SettingsContext.Provider value={{ open, openSettings, closeSettings, activeTab, setActiveTab }}>
      {children}
    </SettingsContext.Provider>
  )
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider')
  return ctx
}
