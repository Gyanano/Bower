import { useState } from 'react'

const PANELS = [
  ['光的档案', '十月十二日至一月五日'],
  ['旧粮仓美术馆', '二层与楼梯间'],
  ['十六时停止入场', '周一闭馆'],
]

export default function FoldCard({
  duration = 620,
  stagger = 110,
  perspective = 900,
}) {
  const [open, setOpen] = useState(false)

  const panel = (i) => {
    if (i === PANELS.length) return null
    const closed = i === 0 ? 0 : i % 2 ? -178 : 178
    const delay = (open ? i : PANELS.length - i) * stagger
    return (
      <div
        className="absolute left-0 w-[228px] origin-top [transform-style:preserve-3d]"
        style={{
          top: i === 0 ? 0 : 72,
          transform: `rotateX(${open ? 0 : closed}deg)`,
          transition: `transform ${duration}ms cubic-bezier(.32, .72, 0, 1) ${i ? delay : 0}ms`,
        }}
      >
        <div className={`h-[72px] px-4 py-3 text-left text-[#15181C] ${i % 2 ? 'bg-[#D9DEE2]' : 'bg-[#F1F3F5]'}`}>
          <b className="block text-[17px] font-semibold leading-6">{PANELS[i][0]}</b>
          <span className="text-[14px] leading-5 text-[#59616A]">{PANELS[i][1]}</span>
        </div>
        {panel(i + 1)}
      </div>
    )
  }

  return (
    <button
      onClick={() => setOpen(!open)}
      className="relative h-[216px] w-[228px]"
      style={{ perspective, transform: `translateY(${open ? 0 : 72}px)`, transition: `transform ${duration}ms cubic-bezier(.32, .72, 0, 1)` }}
    >
      {panel(0)}
    </button>
  )
}
