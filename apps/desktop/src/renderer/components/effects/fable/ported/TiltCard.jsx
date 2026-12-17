import { useRef, useState } from 'react'

export default function TiltCard({
  angle = 16,
  depth = 46,
  settle = 640,
}) {
  const field = useRef(null)
  const [at, setAt] = useState(null)

  const track = (e) => {
    const box = field.current.getBoundingClientRect()
    setAt([(e.clientX - box.left) / box.width - 0.5, (e.clientY - box.top) / box.height - 0.5])
  }
  const [x, y] = at || [0, 0]
  const motion = { transition: `transform ${at ? 110 : settle}ms cubic-bezier(.2, 1, .3, 1)` }
  const layer = (z) => ({ ...motion, transform: `translateZ(${at ? z : 0}px)` })

  return (
    <div ref={field} onPointerMove={track} onPointerLeave={() => setAt(null)} className="grid h-[250px] w-[360px] place-items-center [perspective:820px]">
      <div
        className="relative h-[176px] w-[268px] rounded-[18px] bg-[#2B56F5] p-5 text-white [transform-style:preserve-3d]"
        style={{ ...motion, transform: `rotateX(${-y * angle * 2}deg) rotateY(${x * angle * 2}deg)` }}
      >
        <div className="text-[15px] font-medium text-white/90" style={layer(depth * 0.5)}>登机口 B14</div>
        <div className="mt-1 text-[40px] font-semibold leading-none tracking-[-.04em]" style={layer(depth)}>CTU AKL</div>
        <div className="absolute inset-x-5 bottom-5 flex justify-between text-[15px] font-medium" style={layer(depth * 0.7)}>
          <span>22:05</span>
          <span className="text-white/90">座位 11A</span>
        </div>
        <div className="absolute right-5 top-5 h-9 w-9 rounded-full border-[6px] border-white" style={layer(depth * 1.3)} />
      </div>
    </div>
  )
}
