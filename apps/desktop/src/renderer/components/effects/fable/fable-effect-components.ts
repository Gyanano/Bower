import type { ComponentType } from "react";
import type { EffectParamValue } from "@/lib/effect-registry";
import DecodeText from "./ported/DecodeText.jsx";
import DotPhase from "./ported/DotPhase.jsx";
import DotRipple from "./ported/DotRipple.jsx";
import FoldCard from "./ported/FoldCard.jsx";
import HoldToConfirm from "./ported/HoldToConfirm.jsx";
import Loupe from "./ported/Loupe.jsx";
import MagneticButton from "./ported/MagneticButton.jsx";
import MagnifyDock from "./ported/MagnifyDock.jsx";
import MaskedLines from "./ported/MaskedLines.jsx";
import MenuMorph from "./ported/MenuMorph.jsx";
import MorphingSubmit from "./ported/MorphingSubmit.jsx";
import Odometer from "./ported/Odometer.jsx";
import ShutterFlip from "./ported/ShutterFlip.jsx";
import SpanMeasure from "./ported/SpanMeasure.jsx";
import StackedToasts from "./ported/StackedToasts.jsx";
import StretchTabs from "./ported/StretchTabs.jsx";
import TickRing from "./ported/TickRing.jsx";
import TickSlider from "./ported/TickSlider.jsx";
import TiltCard from "./ported/TiltCard.jsx";
import UndoSeam from "./ported/UndoSeam.jsx";
import WeightWave from "./ported/WeightWave.jsx";

export type FableEffectComponent = ComponentType<Record<string, EffectParamValue>>;

const asEffect = (component: unknown): FableEffectComponent => component as FableEffectComponent;

export const FABLE_EFFECT_COMPONENTS: Readonly<Record<string, FableEffectComponent>> = {
  magnetic: asEffect(MagneticButton),
  loupe: asEffect(Loupe),
  weight: asEffect(WeightWave),
  shutter: asEffect(ShutterFlip),
  tabs: asEffect(StretchTabs),
  tilt: asEffect(TiltCard),
  odometer: asEffect(Odometer),
  menu: asEffect(MenuMorph),
  hold: asEffect(HoldToConfirm),
  ripple: asEffect(DotRipple),
  lines: asEffect(MaskedLines),
  dock: asEffect(MagnifyDock),
  tickring: asEffect(TickRing),
  foldcard: asEffect(FoldCard),
  submit: asEffect(MorphingSubmit),
  tickslider: asEffect(TickSlider),
  dotphase: asEffect(DotPhase),
  toasts: asEffect(StackedToasts),
  decode: asEffect(DecodeText),
  "undo-seam": asEffect(UndoSeam),
  "span-measure": asEffect(SpanMeasure),
};
