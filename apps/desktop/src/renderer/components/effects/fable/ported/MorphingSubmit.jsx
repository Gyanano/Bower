import { useState } from 'react'

export default function MorphingSubmit({
  morph = 420,
  wait = 1100,
  width = 176,
}) {
  const [step, setStep] = useState(0) // 0 待提交，1 提交中，2 完成

  const run = () => {
    if (step) return
    setStep(1)
    setTimeout(() => setStep(2), wait)
    setTimeout(() => setStep(0), wait + 1500)
  }
  const fade = (on) => ({ opacity: on ? 1 : 0, transition: `opacity ${morph / 2}ms` })

  return (
    <button
      onClick={run}
      aria-busy={step === 1}
      className="relative grid h-14 place-items-center overflow-hidden rounded-full text-[17px] font-semibold"
      style={{
        width: step ? 56 : width,
        background: step === 2 ? '#2FBF8F' : '#F1F3F5',
        color: '#121315',
        transition: `width ${morph}ms cubic-bezier(.32, .72, 0, 1), background ${morph}ms`,
      }}
    >
      <span className="whitespace-nowrap" style={fade(step === 0)}>发布组件</span>
      <svg viewBox="0 0 24 24" className="absolute h-7 w-7 animate-spin" style={fade(step === 1)}>
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.4" strokeDasharray="40 60" />
      </svg>
      <svg viewBox="0 0 24 24" className="absolute h-7 w-7">
        <path
          d="M5.5 12.5 10 17l8.5-9.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          pathLength="1"
          strokeDasharray="1"
          style={{ strokeDashoffset: step === 2 ? 0 : 1, transition: `stroke-dashoffset ${morph}ms ease-out` }}
        />
      </svg>
    </button>
  )
}
