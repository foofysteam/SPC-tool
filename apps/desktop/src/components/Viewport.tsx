import { OrbitControls, Grid } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';

/** Placeholder 3D viewport proving the React Three Fiber / Three.js stack in the shell. */
export default function Viewport() {
  return (
    <Canvas camera={{ position: [4, 3, 5], fov: 45 }} aria-hidden>
      <color attach="background" args={['#0f1115']} />
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 8, 3]} intensity={1.2} />
      <Grid
        args={[20, 20]}
        cellColor="#2a3040"
        sectionColor="#4a5570"
        fadeDistance={25}
        infiniteGrid
      />
      <OrbitControls enablePan={false} makeDefault />
    </Canvas>
  );
}
