import { useState } from 'react'
import { cn } from '@/lib/cn'

const TABS = ['Audio', 'Transcription', 'AI', 'Account', 'Feedback'] as const
type Tab = typeof TABS[number]

export function SettingsPage() {
  const [activeTab, setActiveTab] = useState<Tab>('Audio')

  return (
    <div className="flex h-full" style={{ background: '#0f0f0f' }}>
      <div className="max-w-[760px] w-full mx-auto px-8 pt-12">
        <h1 className="text-[24px] font-semibold tracking-tight mb-6">Settings</h1>

        {/* Tab bar */}
        <div className="flex gap-1 border-b mb-8" style={{ borderColor: 'rgba(255,255,255,0.07)' }}>
          {TABS.map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={cn(
                'text-[13.5px] font-[550] px-[14px] py-[10px] border-none cursor-pointer bg-transparent -mb-px border-b-2 transition-colors hover:text-white',
                activeTab === tab ? 'text-white border-[#7d6bff]' : 'border-transparent'
              )}
              style={{ color: activeTab === tab ? '#fff' : 'rgba(255,255,255,0.45)' }}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="text-[14px]" style={{ color: 'rgba(255,255,255,0.4)' }}>
          {activeTab} settings — coming in Phase 6.
        </div>
      </div>
    </div>
  )
}
