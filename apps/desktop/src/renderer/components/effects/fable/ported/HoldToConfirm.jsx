import { useRef, useState } from 'react'

export default function HoldToConfirm({
  duration = 900,
  rewind = 260,
  radius = 12,
}) {
  const [phase, setPhase] = useState('idle') // idle, holding, done
  const timer = useRef(0)

  const press = () => {
    if (phase === 'done') return
    setPhase('holding')
    timer.current = setTimeout(() => {
      setPhase('done')
      timer.current = setTimeout(() => setPhase('idle'), 1400)
    }, duration)
  }
  const release = () => {
    if (phase !== 'holding') return
    clearTimeout(timer.current)
    setPhase('idle')
  }

  const isPress = (e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat

  const label = phase === 'done' ? '已移到回收站' : '按住以删除'
  const face = 'absolute inset-0 grid place-items-center text-[17px] font-semibold'

  return (
    <button
      onPointerDown={press}
      onPointerUp={release}
      onPointerLeave={release}
      onKeyDown={(e) => isPress(e) && press()}
      onKeyUp={release}
      onBlur={release}
      className="relative h-14 w-[208px] select-none overflow-hidden bg-[#26292D] transition-transform duration-150"
      style={{ borderRadius: radius, transform: phase === 'holding' ? 'scale(.975)' : 'none' }}
    >
      <span className={`${face} text-[#C9CED4]`}>{label}</span>
      <span
        aria-hidden
        className={`${face} bg-[#F1F3F5] text-[#121315]`}
        style={{
          clipPath: phase === 'idle' ? 'inset(0 100% 0 0)' : 'inset(0 0% 0 0)',
          transition: `clip-path ${phase === 'holding' ? duration : rewind}ms ${phase === 'holding' ? 'linear' : 'ease-out'}`,
        }}
      >
        {label}
      </span>
    </button>
  )
}
