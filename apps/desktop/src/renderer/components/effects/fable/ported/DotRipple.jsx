import { useEffect, useRef } from 'react'

export default function DotRipple({
  gap = 18,
  reach = 78,
  force = 20,
}) {
  const canvas = useRef(null)
  const pointer = useRef(null)

  useEffect(() => {
    const el = canvas.current
    const ctx = el.getContext('2d')
    const ratio = 2
    el.width = el.offsetWidth * ratio
    el.height = el.offsetHeight * ratio
    const dots = []
    for (let y = gap / 2; y < el.offsetHeight; y += gap)
      for (let x = gap / 2; x < el.offsetWidth; x += gap) dots.push({ x, y, dx: 0, dy: 0 })

    let frame = 0
    const draw = () => {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, el.offsetWidth, el.offsetHeight)
      for (const dot of dots) {
        let tx = 0, ty = 0, near = 0
        if (pointer.current) {
          const ox = dot.x - pointer.current[0], oy = dot.y - pointer.current[1]
          const d = Math.hypot(ox, oy) || 1
          near = Math.exp(-((d / reach) ** 2))
          tx = (ox / d) * near * force
          ty = (oy / d) * near * force
        }
        dot.dx += (tx - dot.dx) * 0.16
        dot.dy += (ty - dot.dy) * 0.16
        ctx.fillStyle = `rgba(241, 243, 245, ${0.26 + near * 0.74})`
        ctx.beginPath()
        ctx.arc(dot.x + dot.dx, dot.y + dot.dy, 1.5 + near * 1.5, 0, 7)
        ctx.fill()
      }
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [gap, reach, force])

  const track = (e) => {
    const box = canvas.current.getBoundingClientRect()
    const unit = canvas.current.offsetWidth / box.width
    pointer.current = [(e.clientX - box.left) * unit, (e.clientY - box.top) * unit]
  }

  return (
    <canvas
      ref={canvas}
      onPointerMove={track}
      onPointerLeave={() => { pointer.current = null }}
      className="h-[270px] w-[400px]"
    />
  )
}
