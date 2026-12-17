import { useState } from 'react'

const TABS = ['暗房', '特效', '基因', '工坊']

export default function StretchTabs({
  lead = 220,
  trail = 420,
  radius = 12,
}) {
  const [active, setActive] = useState(0)
  const [forward, setForward] = useState(true)
  const go = (i) => {
    setForward(i > active)
    setActive(i)
  }
  const ease = 'cubic-bezier(.32, .72, 0, 1)'

  return (
    <div role="tablist" className="relative flex bg-[#202327] p-1" style={{ borderRadius: radius + 4 }}>
      <span
        className="absolute inset-y-1 bg-[#F1F3F5]"
        style={{
          borderRadius: radius,
          left: 4 + active * 80,
          right: 4 + (TABS.length - 1 - active) * 80,
          transition: `left ${forward ? trail : lead}ms ${ease}, right ${forward ? lead : trail}ms ${ease}`,
        }}
      />
      {TABS.map((name, i) => (
        <button
          key={name}
          role="tab"
          aria-selected={i === active}
          onClick={() => go(i)}
          className={`relative h-11 w-20 text-[16px] font-medium transition-colors duration-200 ${i === active ? 'text-[#121315]' : 'text-[#A8ADB4]'}`}
        >
          {name}
        </button>
      ))}
    </div>
  )
}
