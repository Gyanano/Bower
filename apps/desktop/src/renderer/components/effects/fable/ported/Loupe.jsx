import { useRef, useState } from 'react'

const Page = () => (
  <div className="w-[320px] p-4 text-[13px] leading-[1.7]">
    <b className="mb-1 block text-[15px] font-semibold">曲线的手感</b>
    一段 420 毫秒的位移，前 80 毫秒决定它像不像真的。快速起步，长长地收尾，手指离开以后它还在滑行，眼睛才会相信它有重量。
  </div>
)

export default function Loupe({
  zoom = 1.9,
  size = 116,
  follow = 90,
}) {
  const field = useRef(null)
  const [at, setAt] = useState(null)

  const track = (e) => {
    const box = field.current.getBoundingClientRect()
    const unit = field.current.offsetWidth / box.width
    setAt([(e.clientX - box.left) * unit, (e.clientY - box.top) * unit])
  }
  const [x, y] = at || [160, 70]
  const reach = size / 2

  return (
    <div ref={field} onPointerMove={track} onPointerLeave={() => setAt(null)} className="relative cursor-none text-[#8A9098]">
      <Page />
      <div
        aria-hidden
        className="pointer-events-none absolute bg-[#F1F3F5] text-[#121315]"
        style={{
          inset: -reach,
          padding: reach,
          clipPath: `circle(${at ? reach : 0}px at ${x + reach}px ${y + reach}px)`,
          transition: `clip-path ${follow}ms ease-out`,
        }}
      >
        <div style={{ transformOrigin: `${x}px ${y}px`, transform: `scale(${zoom})`, transition: `transform-origin ${follow}ms ease-out` }}>
          <Page />
        </div>
      </div>
    </div>
  )
}
