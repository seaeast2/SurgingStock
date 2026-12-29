import {
  Component,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as T from 'three';
import { colors, signals, type Options } from '../board';
import { points, type Diagram } from '../Chart';

type Props = {
  d: Diagram;
  fps: number;
  quality: Options['quality'];
  burst?: number;
  volume: number;
};
type Origin = [number, number, number];

class Guard extends Component<
  { children: ReactNode; fail: (reason: string) => void },
  { broken: boolean }
> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  componentDidCatch(error: Error) {
    this.props.fail(/WebGL|context/i.test(error.message) ? 'WebGL 초기화 실패' : '그래픽 오류');
  }
  render() {
    return this.state.broken ? null : this.props.children;
  }
}

// One rendering clock per canvas. Stop on unmount, even when the browser source is reloaded.
function Clock({ fps, degrade, lost }: { fps: number; degrade: () => void; lost: () => void }) {
  const { invalidate, gl } = useThree();
  useEffect(() => {
    const el = gl.domElement;
    el.addEventListener('webglcontextlost', lost);
    let handle = 0,
      last = 0,
      start = performance.now(),
      count = 0;
    const step = 1000 / fps;
    const loop = (now: number) => {
      handle = requestAnimationFrame(loop);
      if (document.hidden) {
        start = now;
        count = 0;
        return;
      }
      if (now - last < step - 0.75) return;
      last = now - ((now - last) % step);
      if (now - last > step - 0.75) last = now;
      invalidate();
      count++;
      if (now - start >= 6000) {
        if ((1000 * count) / (now - start) < fps * 0.72) degrade();
        count = 0;
        start = now;
      }
    };
    handle = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(handle);
      el.removeEventListener('webglcontextlost', lost);
    };
  }, [fps, gl, invalidate, degrade, lost]);
  return null;
}

const basicVertex = `
  varying vec2 v;
  void main(){
    v = uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
const haze = `
  varying vec2 v;
  uniform vec3 tint;
  void main(){
    float dist = length(v-.5)*2.;
    gl_FragColor=vec4(tint,pow(max(0.,1.-dist),2.7));
    #include <colorspace_fragment>
  }`;
function Glow({ color, size }: { color: string; size: number }) {
  return (
    <mesh>
      <planeGeometry args={[size, size]} />
      <shaderMaterial
        vertexShader={basicVertex}
        fragmentShader={haze}
        uniforms={{ tint: { value: new T.Color(color) } }}
        transparent
        blending={T.AdditiveBlending}
        depthWrite={false}
      />
    </mesh>
  );
}

// The front edge follows the prices exactly. Depth is confined to the translucent surface.
function Ribbon({
  coords,
  color,
  bright,
}: {
  coords: (number[] | null)[];
  color: string;
  bright: boolean;
}) {
  const data = useMemo(() => {
    const geo = new T.BufferGeometry();
    // 6 vertices per adjacent pair, three strips for body, cap and luminous edge.
    const pos = new T.BufferAttribute(new Float32Array(18 * 3 * 1600), 3);
    const tint = new T.BufferAttribute(new Float32Array(18 * 4 * 1600), 4);
    geo.setAttribute('position', pos);
    geo.setAttribute('color', tint);
    return { geo, pos, tint };
  }, []);
  useLayoutEffect(() => {
    const { geo, pos, tint } = data;
    const c = new T.Color(color);
    let n = 0;
    function put(p: number[], dx: number, dy: number, z: number, alpha: number, white = false) {
      pos.setXYZ(n, p[0] + dx, dy === -1 ? -114 : p[1] + dy, z);
      tint.setXYZW(n++, white ? 1 : c.r, white ? 0.8 : c.g, white ? 0.7 : c.b, alpha);
    }
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1],
        b = coords[i];
      if (!a || !b) continue;
      for (const [j, p] of [a, b, b, a, b, a].entries()) {
        const back = j === 2 || j >= 4;
        put(p, 0, back ? -1 : 0, -4, back ? 0.015 : 0.53);
      }
      for (const [j, p] of [a, b, b, a, b, a].entries()) {
        const back = j === 2 || j >= 4;
        put(p, back ? 9 : 0, back ? 13 : 0, back ? -22 : 0, back ? 0.1 : 0.95);
      }
      for (const [j, p] of [a, b, b, a, b, a].entries()) {
        const back = j === 2 || j >= 4;
        put(p, 0, back ? 2.1 : -2.1, 2, 1, back);
      }
    }
    geo.setDrawRange(0, n);
    pos.needsUpdate = tint.needsUpdate = true;
  }, [coords, color, data]);
  useEffect(() => () => data.geo.dispose(), [data]);
  return (
    <>
      <mesh geometry={data.geo} frustumCulled={false}>
        <meshBasicMaterial
          vertexColors
          side={T.DoubleSide}
          transparent
          depthWrite={false}
          forceSinglePass
        />
      </mesh>
      {bright && (
        <mesh geometry={data.geo} frustumCulled={false} position={[0, 2, -5]}>
          <meshBasicMaterial
            vertexColors
            side={T.DoubleSide}
            transparent
            opacity={0.36}
            depthWrite={false}
            blending={T.AdditiveBlending}
            forceSinglePass
          />
        </mesh>
      )}
    </>
  );
}

function Beacon({ origin, color, bright }: { origin: Origin; color: string; bright: boolean }) {
  const ref = useRef<T.Group>(null!);
  useFrame(({ clock }) =>
    ref.current.scale.setScalar(1 + 0.13 * Math.sin((clock.elapsedTime * Math.PI) / 3)),
  );
  return (
    <group ref={ref} position={origin}>
      {bright && <Glow color={color} size={98} />}
      <mesh>
        <sphereGeometry args={[6, 20, 14]} />
        <meshBasicMaterial color="#fffce9" />
      </mesh>
      <mesh>
        <ringGeometry args={[10, 11.6, 40]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </group>
  );
}

function Bars({ d, bright }: { d: Diagram; bright: boolean }) {
  const shine = useRef<T.Mesh>(null!);
  const gap = 550 / d.bars.length;
  const width = Math.min(112, gap * 0.57);
  const last = d.bars.length - 1;
  const h = d.bars[last] * 181;
  useFrame(({ clock }) => {
    if (shine.current) shine.current.position.y = -96 + ((clock.elapsedTime * 0.54) % 1) * h;
  });
  return (
    <>
      {d.bars.map((v, i) =>
        v <= 0 ? null : (
          <group key={i} position={[(i - last / 2) * gap, -96 + v * 90.5, 0]}>
            <mesh rotation={[0.14, -0.24, 0]}>
              <boxGeometry args={[width, v * 181, 38]} />
              <meshStandardMaterial
                color={d.color}
                roughness={0.25}
                metalness={0.2}
                emissive={d.color}
                emissiveIntensity={i === last ? 0.6 : 0.07}
              />
            </mesh>
            {i === last && bright && (
              <group position={[0, v * 90.5, 24]}>
                <Glow size={116} color={d.color} />
              </group>
            )}
          </group>
        ),
      )}
      <mesh ref={shine} position={[(last / 2) * gap, 0, 30]}>
        <planeGeometry args={[width, 3]} />
        <meshBasicMaterial color="white" transparent opacity={0.75} />
      </mesh>
      {d.average != null && (
        <mesh position={[0, -96 + d.average * 181, 42]}>
          <planeGeometry args={[580, 1.6]} />
          <meshBasicMaterial color="white" transparent opacity={0.8} />
        </mesh>
      )}
    </>
  );
}
function Particles({
  color,
  origin,
  burst,
  count,
}: {
  color: string;
  origin: Origin;
  burst?: number;
  count: number;
}) {
  const ref = useRef<T.BufferAttribute>(null!);
  const wave = useRef<T.Mesh<T.RingGeometry, T.MeshBasicMaterial>>(null!);
  const start = useRef(-10);
  const pos = useMemo(() => new Float32Array(3 * 560), []);
  const clock = useThree((s) => s.clock);
  useEffect(() => {
    if (burst !== undefined) start.current = clock.elapsedTime;
  }, [burst, clock]);
  useFrame(() => {
    const t = clock.elapsedTime;
    const age = t - start.current;
    const attr = ref.current;
    for (let i = 0; i < count; i++) {
      attr.setXYZ(
        i,
        ((i * 31.32 + t * (6 + (i % 28))) % 600) - 300,
        ((i * 67.7 + t * (5 + (i % 15))) % 230) - 115,
        -50 + (i % 30),
      );
    }
    const active = age < 1.25;
    for (let i = 0; i < 112; i++) {
      const speed = 50 + ((i * 31) % 152);
      attr.setXYZ(
        count + i,
        active ? origin[0] + Math.cos(i * 2.4) * speed * age : 999,
        origin[1] + Math.sin(i * 2.4) * speed * age - 95 * age * age,
        28,
      );
    }
    attr.needsUpdate = true;
    wave.current.visible = active;
    wave.current.scale.setScalar(10 + age * 210);
    wave.current.material.opacity = Math.max(0, 0.9 - age * 0.9);
  });
  return (
    <>
      <points frustumCulled={false}>
        <bufferGeometry drawRange={{ start: 0, count: count + 112 }}>
          <bufferAttribute ref={ref} attach="attributes-position" args={[pos, 3]} />
        </bufferGeometry>
        <pointsMaterial
          size={1.85}
          color={color}
          transparent
          opacity={0.46}
          depthWrite={false}
          blending={T.AdditiveBlending}
        />
      </points>
      <mesh ref={wave} position={origin}>
        <ringGeometry args={[0.984, 1, 80]} />
        <meshBasicMaterial color="#ffdb87" transparent depthWrite={false} />
      </mesh>
    </>
  );
}

function Scene({ d, burst, volume, density }: Props & { density: number }) {
  const { width, height } = useThree((s) => s.viewport);
  const multi = d.mode === 'multi';
  const bright = density === 0;
  const coords = useMemo(
    () => points(d.prices, 562, 155, d.times).map((p) => p && [p[0] - 282, 73 - p[1]]),
    [d],
  );
  const tip = coords.at(-1);
  const count = Math.round(Math.min(180, 38 + volume * 18) / (density + 1));
  const origin: Origin = multi
    ? [0, 0, 26]
    : d.bars.length
      ? [275 * (1 - 1 / d.bars.length), -96 + d.bars.at(-1)! * 181, 32]
      : [tip?.[0] ?? 0, tip?.[1] ?? 0, 15];
  return (
    <group scale={[width / 600, height / 230, height / 230]}>
      <ambientLight intensity={0.6} />
      <directionalLight position={[180, 370, 130]} intensity={2.7} />
      {multi ? (
        <group scale={[((height / width) * 600) / 230, 1, 1]}>
          {signals.map((sig, i) => (
            <mesh key={sig} rotation={[0, 0, (-i * Math.PI) / 2 + 0.04]}>
              <torusGeometry args={[86, 10, 16, 48, Math.PI / 2 - 0.08]} />
              <meshStandardMaterial
                color={d.hits.includes(sig) ? colors[sig] : '#22334b'}
                emissive={d.hits.includes(sig) ? colors[sig] : '#000000'}
                emissiveIntensity={0.6}
              />
            </mesh>
          ))}
        </group>
      ) : d.bars.length ? (
        <Bars d={d} bright={bright} />
      ) : (
        <>
          <Ribbon coords={coords} color={d.color} bright={bright} />
          {tip && <Beacon origin={origin} color={d.color} bright={bright} />}
        </>
      )}
      <Particles origin={origin} count={count} color={d.color} burst={burst} />
    </group>
  );
}

export default function LightStage(props: Props & { fallback: ReactNode; monitor: boolean }) {
  const [failed, fail] = useState('');
  const [ready, mark] = useState(false);
  const [drops, setDrops] = useState(0);
  const handlers = useMemo(
    () => ({
      lost: () => fail('WebGL 연결 끊김'),
      degrade: () => setDrops((n) => Math.min(3, n + 1)),
    }),
    [],
  );
  const level = (props.quality === 'high' ? 0 : props.quality === 'normal' ? 1 : 2) + drops;
  if (failed)
    return (
      <>
        {props.fallback}
        {props.monitor && <small className="renderer">2D · {failed}</small>}
      </>
    );
  return (
    <>
      {!ready && props.fallback}
      <div className="scene">
        <Guard fail={fail}>
          <Canvas
            orthographic
            camera={{ position: [0, 0, 600], near: 0.1, far: 1400 }}
            frameloop="demand"
            gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
            dpr={[1.6, 1.4, 1, 0.75][Math.min(3, level)]}
            onCreated={() => mark(true)}
            fallback={props.fallback}
          >
            <Clock fps={props.fps} {...handlers} />
            <Scene {...props} density={level} />
          </Canvas>
        </Guard>
      </div>
      {props.monitor && (
        <small className="renderer">
          {ready ? 'WebGL 2 · ' + props.fps + 'fps 목표' : '3D 준비 중'}
        </small>
      )}
    </>
  );
}
