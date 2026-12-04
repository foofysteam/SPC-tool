import { OrbitControls, Grid } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';

export interface ViewportProps {
  widthMm?: number;
  heightMm?: number;
  depthMm?: number;
  wallWidthMm?: number;
  wallHeightMm?: number;
  materialColor?: string;
  metallic?: number;
  roughness?: number;
  ledColorHex?: string | null;
}

/** True-scale Three.js architectural signage stage (1 world unit = 1 meter). */
export default function Viewport({
  widthMm = 1800,
  heightMm = 450,
  depthMm = 50,
  wallWidthMm,
  wallHeightMm,
  materialColor = '#cbd5e1',
  metallic = 0.75,
  roughness = 0.28,
  ledColorHex = '#fde68a',
}: ViewportProps) {
  const w = Math.max(0.1, widthMm / 1000);
  const h = Math.max(0.05, heightMm / 1000);
  const d = Math.max(0.01, depthMm / 1000);
  const wallW = wallWidthMm ? wallWidthMm / 1000 : Math.max(w * 2, 4);
  const wallH = wallHeightMm ? wallHeightMm / 1000 : Math.max(h * 3, 2.6);

  return (
    <Canvas camera={{ position: [0, wallH * 0.55, Math.max(wallW, 3.2)], fov: 42 }} aria-hidden>
      <color attach="background" args={['#0f1115']} />
      <ambientLight intensity={0.85} />
      <hemisphereLight args={['#e2e8f0', '#1e293b', 0.9]} />
      <directionalLight position={[4, 7, 5]} intensity={1.8} />
      <directionalLight position={[-4, 3, 4]} intensity={0.9} />
      <pointLight position={[0, wallH * 0.7, 2.5]} intensity={1.5} />

      {/* Architectural backing wall reference */}
      <mesh position={[0, wallH / 2, -0.04]}>
        <boxGeometry args={[wallW, wallH, 0.04]} />
        <meshStandardMaterial color="#1e2533" roughness={0.85} metalness={0.05} />
      </mesh>

      {/* Calibrated 1:1 signage assembly */}
      <mesh position={[0, wallH * 0.58, d / 2]}>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial
          color={materialColor}
          metalness={Math.min(metallic, 0.55)}
          roughness={Math.max(roughness, 0.25)}
        />
      </mesh>

      {/* Halo / LED backlight glow plane when LED module selected */}
      {ledColorHex && (
        <mesh position={[0, wallH * 0.58, -0.012]}>
          <planeGeometry args={[w * 1.06, h * 1.12]} />
          <meshBasicMaterial color={ledColorHex} transparent opacity={0.45} />
        </mesh>
      )}

      <Grid
        args={[20, 20]}
        cellColor="#2a3040"
        sectionColor="#4a5570"
        fadeDistance={20}
        infiniteGrid
      />
      <OrbitControls target={[0, wallH * 0.5, 0]} makeDefault />
    </Canvas>
  );
}
