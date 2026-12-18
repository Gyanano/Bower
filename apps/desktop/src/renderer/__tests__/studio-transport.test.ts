import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  clampTime,
  hasPreviewMotion,
  StudioTransport,
  seekWindow,
} from "@/components/fable/StudioTransport";

function html(code: string, animatedReference = false) {
  return renderToStaticMarkup(
    React.createElement(StudioTransport, {
      code,
      animatedReference,
      videoReference: false,
      video: { current: null },
      overlay: { current: null },
      showOverlay: false,
    }),
  );
}
it("disables all controls and displays no invented duration for two static inputs", () => {
  const page = html("export default function Static(){return <div />}");
  expect(page).toContain("静态组件");
  expect(page.match(/disabled=""/g)).toHaveLength(7);
  expect(page).not.toMatch(/\d+\.\d+ s/);
});
it("keeps unseekable previews separate from video transport", () => {
  for (const code of [
    "animation: fade 300ms",
    "<canvas />",
    "useEffect(() => {})",
    "requestAnimationFrame(run)",
    "transform.transition",
    "element.animate()",
    "<animateTransform />",
    "<video />",
    "setTimeout(fn,0)",
    "<motion.div />",
    "className='animate-pulse'",
  ]) {
    expect(hasPreviewMotion(code)).toBe(true);
    expect(html(code)).toContain("组件仅预览");
  }
  expect(html("", true)).toContain("参考动图 · 仅预览");
});
it("uses only a finite contiguous media interval, rejecting unloaded, live or errored video", () => {
  const video = {
    error: null,
    duration: 4,
    seekable: { length: 1, start: () => 0.5, end: () => 6 },
  };
  expect(seekWindow(video)).toEqual({ min: 0.5, max: 4 });
  expect(seekWindow({ ...video, error: {} as MediaError })).toBeNull();
  for (const duration of [0, -1, Infinity, NaN])
    expect(seekWindow({ ...video, duration })).toBeNull();
  for (const length of [0, 2])
    expect(seekWindow({ ...video, seekable: { ...video.seekable, length } })).toBeNull();
  expect(seekWindow({ ...video, seekable: { ...video.seekable, start: () => 7 } })).toBeNull();
  expect(clampTime(9, { min: 0.5, max: 4 })).toBe(4);
  expect(clampTime(0, { min: 0.5, max: 4 })).toBe(0.5);
});
