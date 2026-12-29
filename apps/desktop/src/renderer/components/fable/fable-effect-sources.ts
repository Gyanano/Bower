// Workshop template only. Never add it to the public catalog or seed data.
export const BUILTIN_SWITCH_SOURCE = `import { useState } from "react";

export default function Switch() {
  const [on, setOn] = useState(false);
  return (
    <button type="button" role="switch" aria-label="开关"
      aria-checked={on} onClick={() => setOn(!on)}
      style={{
        width: 72, height: 40, padding: 4, border: 0, borderRadius: 24,
        cursor: "pointer", background: on ? "#187758" : "#71717a",
      }}>
      <span style={{
        display: "block", width: 32, height: 32, borderRadius: "50%",
        background: "white", transform: on ? "translateX(32px)" : "none",
        boxShadow: "0 2px 5px #0003",
      }} />
    </button>
  );
}`;
