import { type ReactNode, useEffect, useRef, useState } from "react";

export interface StudioLightBeamProps {
  intensity?: number;
  beamWidth?: number;
  dispersion?: number;
  dustDensity?: number;
  beamAngle?: number;
  tint?: "alabaster" | "tungsten" | "daylight";
  scrollProgress?: number;
  interactive?: boolean;
  paused?: boolean;
  forceReducedMotion?: boolean;
  /** Optional Bower vault accent hex applied over the light source tint. */
  accentHex?: string | null;
  className?: string;
  children?: ReactNode;
}

const vertex = `#version 300 es
in vec2 point;
void main(){gl_Position = vec4(point,0.,1.);}`;

const fragment = `#version 300 es
precision highp float;
uniform vec2 resolution, pointer;
uniform float time, intensity, width, dispersion, density, angle, progress;
uniform vec3 tint;
out vec4 color;

float sq(float x){return x*x;}
float noise(vec2 p){
  return fract(52.982 * fract(dot(p,vec2(.06711056,.00583715))));
}
float hash(vec2 p){
  vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
// Two depths of motes, each drifting within its own advected cell.
float dust(vec2 p, float size, float seed){
  vec2 uv=p/size+vec2(.04,-.085)*time*seed;
  vec2 id=floor(uv);
  float h=hash(id);
  vec2 center=.18+.64*vec2(hash(id+33.7),hash(id-67.));
  vec2 delta=(fract(uv)-center+.1*sin(time*.45+id.yx))*size;
  float d2=dot(delta,delta);
  return step(1.-density,h)*(.35+.65*sq(sin(h*82.+time*.74)))*
    (exp(-d2/(.38+1.25*h))+.13*exp(-d2/11.));
}
void main(){
  vec2 p=vec2(gl_FragCoord.x,resolution.y-gl_FragCoord.y)/resolution;
  float aspect=resolution.x/resolution.y;
  float y=p.y;
  float slope=tan(radians(angle)+.17*pointer.x-.25*progress);
  float x=(p.x-.5)*aspect-(y-.19)*slope;
  float depth=max(.0,y-.015);
  float focus=.67-.29*progress+.055*pointer.y;
  float aperture=width*min(aspect,1.6)*.24;
  float halfWidth=aperture+depth*width*(1.06-.43*progress);
  float a=x/halfWidth;
  float edge=abs(x)-halfWidth;
  float sigma=.025+depth*.235;
  float falloff=exp(-depth*(2.95+progress*.6));
  float shaft=exp(-sq(a)*1.65)*.38+.26*(1.-smoothstep(-sigma*1.35,sigma,edge));
  // Fine striations in the diffuser project from a common vanishing point.
  float streaks=.925+.032*cos(13.*a)+.016*sin(38.*a+.3*sin(time*.2))+.014*cos(53.*a);
  float air=falloff*shaft*streaks;
  float box=abs(x)-aperture;
  float strip=exp(-y*63.)*(1.-smoothstep(-.02,.03,box));
  float scatter=exp(-y*8.-sq(x/(aperture*1.35+.16+y)))*.45;
  float pool=sq(x/(halfWidth*1.32))+sq((y-focus)/(.026+.044*progress));
  float spot=exp(-pool)*.095+exp(-pool*.14)*.053;
  float light=air+strip*.86+scatter+spot;
  // Schlick Fresnel at the grazing planes. Sample RGB less than a pixel apart.
  float cosI=clamp(abs(edge)*2.4,0.,1.);
  float fresnel=.04+.96*pow(1.-cosI,5.);
  vec3 offset=vec3(-.86,.06,.88)*dispersion*sign(x)/resolution.y;
  vec3 rim=exp(-abs(edge+offset)*(.95/(.0018+.016*y)));
  vec3 fold=exp(-abs(sqrt(pool)-1.+offset*14.)*21.);
  vec3 fringe=(rim*falloff*.073*fresnel+fold*.015)*vec3(1.,.95,1.);
  float particles=0.;
  if(light>.06 && density>0.){
    vec2 px=p*900.*vec2(aspect,1.);
    particles=(dust(px,37.,1.)+dust(px,61.,1.52))*smoothstep(.06,.41,light)*.32;
  }
  vec3 base=vec3(9.,9.,11.)/255.;
  vec3 rgb=base+intensity*((light+particles)*tint+fringe);
  rgb+=(noise(gl_FragCoord.xy)-noise(gl_FragCoord.yx+13.7))/255.;
  color=vec4(rgb,1.);
}`;
const colors = {
  alabaster: [245, 242, 235],
  tungsten: [255, 207, 152],
  daylight: [211, 231, 255],
} satisfies Record<"alabaster" | "tungsten" | "daylight", readonly [number, number, number]>;
type Renderer = "webgl2" | "fallback-static" | "fallback-reduced-motion";
const query = "(prefers-reduced-motion: reduce)";

function parseHexRgb(value: string | null | undefined): [number, number, number] | null {
  if (!value) return null;
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match?.[1]) return null;
  const hex = match[1];
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

export function StudioLightBeam({
  intensity = 1,
  beamWidth = 0.55,
  dispersion = 0.45,
  dustDensity = 0.35,
  beamAngle = 12,
  tint = "alabaster",
  scrollProgress = 0,
  interactive = true,
  paused = false,
  forceReducedMotion = false,
  accentHex = null,
  className,
  children,
}: StudioLightBeamProps) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [reduce, setReduce] = useState(false);
  const [renderer, setRenderer] = useState<Renderer>("fallback-static");
  const settings = {
    intensity,
    beamWidth,
    dispersion,
    dustDensity,
    beamAngle,
    tint,
    scrollProgress,
    interactive,
    paused,
    accentHex,
  };
  const params = useRef(settings);
  const sync = useRef<(() => void) | null>(null);
  const quiet = reduce || forceReducedMotion;
  useEffect(() => {
    params.current = settings;
    sync.current?.();
  });
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setReduce(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const rootNode = root.current;
    const canvasNode = canvas.current;
    if (!rootNode || !canvasNode) return;
    const el = rootNode;
    const surface = canvasNode;
    el.dataset.active = "false";
    let dpr = 1,
      resize = () => {};
    const measure = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      el.dataset.dpr = String(dpr);
      resize();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    const detach = () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
    if (quiet || window.matchMedia(query).matches) {
      setRenderer("fallback-reduced-motion");
      return detach;
    }
    const gl = surface.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) {
      setRenderer("fallback-static");
      return detach;
    }

    let program: WebGLProgram | null = null,
      buffer: WebGLBuffer | null = null,
      vao: WebGLVertexArrayObject | null = null;
    const shaders: WebGLShader[] = [];
    let visible = false,
      ready = false,
      frame = 0,
      last = 0,
      clock = 0,
      count = Number(el.dataset.frameCount);
    let tx = 0,
      ty = 0,
      x = 0,
      y = 0;
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    const loc = (name: string) => uniforms.get(name) ?? null;
    function stop() {
      cancelAnimationFrame(frame);
      frame = last = 0;
      el.dataset.active = "false";
    }
    const dispose = () => {
      stop();
      ready = false;
      // biome-ignore lint/correctness/useHookAtTopLevel: WebGLRenderingContext.useProgram is not a React hook
      gl.useProgram(null);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      for (const shader of shaders.splice(0)) {
        gl.deleteShader(shader);
      }
      vao = buffer = program = null;
      uniforms.clear();
    };
    const draw = (now: number) => {
      frame = 0;
      const s = params.current;
      const dt = last ? Math.min(0.06, (now - last) / 1000) : 0;
      last = now;
      clock += dt;
      const ease = 1 - Math.exp(-dt * 5.8);
      x += ((s.interactive ? tx : 0) - x) * ease;
      y += ((s.interactive ? ty : 0) - y) * ease;
      gl.uniform2f(loc("resolution"), surface.width, surface.height);
      gl.uniform2f(loc("pointer"), x, y);
      gl.uniform1f(loc("time"), clock);
      gl.uniform1f(loc("intensity"), s.intensity);
      gl.uniform1f(loc("width"), Math.max(0.01, s.beamWidth));
      gl.uniform1f(loc("dispersion"), s.dispersion);
      gl.uniform1f(loc("density"), s.dustDensity);
      gl.uniform1f(loc("angle"), s.beamAngle);
      gl.uniform1f(loc("progress"), Math.min(1, Math.max(0, s.scrollProgress)));
      const [r, g, b] = parseHexRgb(s.accentHex) ?? colors[s.tint];
      gl.uniform3f(loc("tint"), r / 255, g / 255, b / 255);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      el.dataset.frameCount = String(++count);
      frame = requestAnimationFrame(draw);
    };
    const run = () => {
      if (!ready || document.hidden || !visible || params.current.paused) {
        stop();
        return;
      }
      if (!frame) frame = requestAnimationFrame(draw);
      el.dataset.active = "true";
    };
    sync.current = run;
    resize = () => {
      const w = Math.max(1, Math.round(el.clientWidth * dpr)),
        h = Math.max(1, Math.round(el.clientHeight * dpr));
      if (surface.width !== w || surface.height !== h) {
        surface.width = w;
        surface.height = h;
        gl.viewport(0, 0, w, h);
      }
    };
    const init = () => {
      try {
        program = gl.createProgram();
        buffer = gl.createBuffer();
        vao = gl.createVertexArray();
        if (!program || !buffer || !vao) throw Error();
        for (const [type, source] of [
          [gl.VERTEX_SHADER, vertex],
          [gl.FRAGMENT_SHADER, fragment],
        ] as const) {
          const shader = gl.createShader(type);
          if (!shader) throw Error();
          shaders.push(shader);
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
            throw Error(gl.getShaderInfoLog(shader) ?? "");
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
          throw Error(gl.getProgramInfoLog(program) ?? "");
        // biome-ignore lint/correctness/useHookAtTopLevel: WebGLRenderingContext.useProgram is not a React hook
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        const point = gl.getAttribLocation(program, "point");
        gl.enableVertexAttribArray(point);
        gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
        for (const key of "resolution pointer time intensity width dispersion density angle progress tint".split(
          " ",
        )) {
          uniforms.set(key, gl.getUniformLocation(program, key));
        }
        resize();
        ready = true;
        setRenderer("webgl2");
        run();
      } catch (error) {
        dispose();
        setRenderer("fallback-static");
        console.warn("Studio light unavailable", error);
      }
    };
    const lost = (e: Event) => {
      e.preventDefault();
      dispose();
      setRenderer("fallback-static");
    };
    const move = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      tx = (e.clientX - rect.left) / rect.width - 0.5;
      ty = (e.clientY - rect.top) / rect.height - 0.5;
    };
    const leave = () => {
      tx = ty = 0;
    };
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      run();
    });
    intersection.observe(el);
    surface.addEventListener("webglcontextlost", lost);
    surface.addEventListener("webglcontextrestored", init);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    document.addEventListener("visibilitychange", run);
    init();
    return () => {
      sync.current = null;
      detach();
      intersection.disconnect();
      surface.removeEventListener("webglcontextlost", lost);
      surface.removeEventListener("webglcontextrestored", init);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", run);
      dispose();
    };
  }, [quiet]);

  const rgb = (parseHexRgb(accentHex) ?? colors[tint]).join(" ");
  return (
    <div
      ref={root}
      className={className}
      data-renderer={renderer}
      data-active="false"
      data-frame-count="0"
      data-dpr="1"
      data-accent={accentHex ?? undefined}
      style={{
        position: "relative",
        isolation: "isolate",
        overflow: "hidden",
        background: "#09090b",
      }}
    >
      <div
        aria-hidden
        style={{
          position: "absolute",
          inset: "0 -40%",
          zIndex: -2,
          opacity: Math.min(1, intensity),
          transformOrigin: "50% 0%",
          transform: `skewX(${beamAngle}deg)`,
          background: `radial-gradient(ellipse ${beamWidth * 17}% 7% at 50% 0%,rgb(${rgb}/.96), transparent),
        radial-gradient(ellipse ${beamWidth * 36}% 100% at 50% 0%,rgb(${rgb}/.4), transparent),
        conic-gradient(from 155deg at 50% 0%, transparent, rgb(${rgb}/.18) 25deg, transparent 50deg)`,
        }}
      />
      <canvas
        ref={canvas}
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          zIndex: -1,
          width: "100%",
          height: "100%",
          opacity: renderer === "webgl2" ? 1 : 0,
        }}
      />
      {children}
    </div>
  );
}
export default StudioLightBeam;
