import { useState } from 'react'

const POOL = ['已收进「微交互」', '8 维提炼完成', 'DESIGN.md 已复制', '组件已送审']

export default function StackedToasts({
  offset = 12,
  shrink = 0.06,
  duration = 420,
}) {
  const [items, setItems] = useState([0, 1, 2])
  const [open, setOpen] = useState(false)
  const push = () => setItems((list) => [...list.slice(-3), list[list.length - 1] + 1])

  return (
    <button
      aria-label="新增一条通知"
      onClick={push}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      className="relative block h-[232px] w-[280px]"
    >
      {items.map((id, i) => {
        const depth = items.length - 1 - i
        return (
          <span
            key={id}
            className="absolute bottom-3 left-0 flex h-[54px] w-full items-center gap-3 rounded-[14px] bg-[#F1F3F5] px-4 text-[16px] font-medium text-[#121315]"
            style={{
              zIndex: i,
              opacity: depth > 2 ? 0 : 1,
              filter: `brightness(${open ? 1 : 1 - depth * 0.2})`,
              transform: open ? `translateY(${-depth * 62}px)` : `translateY(${-depth * offset}px) scale(${1 - depth * shrink})`,
              transition: `transform ${duration}ms cubic-bezier(.2, 1, .3, 1), filter ${duration}ms, opacity ${duration}ms`,
            }}
          >
            <svg viewBox="0 0 16 16" className="h-5 w-5 text-[#12805F]">
              <path d="M2.5 8.5 6.3 12l7.2-8" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
            {POOL[id % POOL.length]}
          </span>
        )
      })}
    </button>
  )
}
