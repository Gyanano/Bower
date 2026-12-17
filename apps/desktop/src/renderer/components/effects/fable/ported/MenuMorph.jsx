import { useRef, useState } from 'react'

const ITEMS = ['粘贴图片', '截取页面', '录制动效', '选择文件']

export default function MenuMorph({
  duration = 460,
  stagger = 34,
  radius = 20,
}) {
  const toggle = useRef(null)
  const [open, setOpen] = useState(false)
  const close = () => {
    setOpen(false)
    toggle.current.focus()
  }
  const onKey = (e) => open && e.key === 'Escape' && close()
  const ease = 'cubic-bezier(.32, .72, 0, 1)'

  return (
    <div className="relative h-[232px] w-[212px]">
      <div
        className="absolute bottom-0 right-0 overflow-hidden bg-[#F1F3F5] text-[#121315]"
        style={{
          width: open ? 212 : 56,
          height: open ? 232 : 56,
          borderRadius: open ? radius : 28,
          transition: `width ${duration}ms ${ease}, height ${duration}ms ${ease}, border-radius ${duration}ms ${ease}`,
        }}
      >
        <div className="absolute bottom-[56px] right-0 w-[212px] px-2 pb-1">
          {ITEMS.map((name, i) => {
            const delay = open ? 90 + i * stagger : 0
            return (
              <button
                key={name}
                onClick={close}
                onKeyDown={onKey}
                tabIndex={open ? 0 : -1}
                className="block h-10 w-full rounded-[12px] px-3 text-left text-[16px] font-medium hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-[#121315]"
                style={{
                  opacity: open ? 1 : 0,
                  transform: open ? 'none' : 'translateY(14px)',
                  transition: `opacity 200ms ease ${delay}ms, transform ${duration}ms ${ease} ${delay}ms`,
                }}
              >
                {name}
              </button>
            )
          })}
        </div>
        <button
          ref={toggle}
          onClick={() => setOpen(!open)}
          onKeyDown={onKey}
          aria-label={open ? '收起' : '收集素材'}
          aria-expanded={open}
          className="absolute bottom-0 right-0 grid h-14 w-14 place-items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-6px] focus-visible:outline-[#121315]"
        >
          <svg viewBox="0 0 24 24" className="h-6 w-6" style={{ transform: `rotate(${open ? 135 : 0}deg)`, transition: `transform ${duration}ms ${ease}` }}>
            <path d="M4 12h16M12 4v16" stroke="currentColor" strokeWidth="2.2" />
          </svg>
        </button>
      </div>
    </div>
  )
}
