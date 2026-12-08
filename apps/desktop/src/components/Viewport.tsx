import { OrbitControls, Grid } from '@react-three/drei';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type CameraPreset = 'three_quarter' | 'front' | 'top' | 'side' | 'fit';

export interface CadViewportProps {
  glbBytes?: ArrayBuffer | null;
  selectedPartId?: string | null;
  selectedFaceId?: string | null;
  cameraPreset?: CameraPreset;
  presetTrigger?: number;
  onSelectPartFace?: (partId: string, faceId: string | null) => void;
}

function parseNodeIdentity(name: string): { partId: string; faceId: string | null } {
  const idx = name.indexOf('__');
  if (idx === -1) return { partId: name, faceId: null };
  return {
    partId: name.slice(0, idx),
    faceId: name.slice(idx + 2) || null,
  };
}

interface LoadedModelProps {
  glbBytes: ArrayBuffer;
  selectedPartId?: string | null;
  selectedFaceId?: string | null;
  cameraPreset: CameraPreset;
  presetTrigger: number;
  onSelectPartFace?: (partId: string, faceId: string | null) => void;
}

function LoadedModel({
  glbBytes,
  selectedPartId,
  selectedFaceId,
  cameraPreset,
  presetTrigger,
  onSelectPartFace,
}: LoadedModelProps) {
  const { camera } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls> | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const [sceneObj, setSceneObj] = useState<THREE.Group | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loader = new GLTFLoader();
    const copy = glbBytes.slice(0);
    loader.parse(
      copy,
      '',
      (gltf) => {
        if (!cancelled) setSceneObj(gltf.scene);
      },
      (err) => {
        console.error('Failed to parse GLB', err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [glbBytes]);

  useEffect(() => {
    const root = groupRef.current;
    if (!root || !sceneObj) return;
    while (root.children.length > 0) {
      root.remove(root.children[0]!);
    }
    const clone = sceneObj.clone(true);
    clone.traverse((child: THREE.Object3D) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        const { partId, faceId } = parseNodeIdentity(mesh.name || mesh.parent?.name || '');
        const mat = mesh.material;
        if (mat instanceof THREE.MeshStandardMaterial) {
          const clonedMat = mat.clone();
          const isFaceSelected = selectedFaceId && faceId === selectedFaceId;
          const isPartSelected = selectedPartId && partId === selectedPartId && !selectedFaceId;
          if (isFaceSelected) {
            clonedMat.emissive = new THREE.Color('#6c8cff');
            clonedMat.emissiveIntensity = 0.45;
          } else if (isPartSelected) {
            clonedMat.emissive = new THREE.Color('#4a6cf7');
            clonedMat.emissiveIntensity = 0.22;
          }
          mesh.material = clonedMat;
        }
      }
    });
    root.add(clone);
  }, [sceneObj, selectedPartId, selectedFaceId]);

  useEffect(() => {
    const root = groupRef.current;
    if (!root || root.children.length === 0) return;
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 0.2);
    const dist = maxDim * 1.9;

    let offset = new THREE.Vector3(0.8, 0.55, 1.0).normalize().multiplyScalar(dist);
    if (cameraPreset === 'front') {
      offset = new THREE.Vector3(0, 0, dist);
    } else if (cameraPreset === 'top') {
      offset = new THREE.Vector3(0, dist, 0.001);
    } else if (cameraPreset === 'side') {
      offset = new THREE.Vector3(dist, 0, 0);
    }

    camera.position.copy(center).add(offset);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    if (controlsRef.current) {
      controlsRef.current.target.copy(center);
      controlsRef.current.update();
    }
  }, [sceneObj, cameraPreset, presetTrigger, camera]);

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const obj = e.object;
    const rawName = obj.name || obj.parent?.name || '';
    if (!rawName || !onSelectPartFace) return;
    const { partId, faceId } = parseNodeIdentity(rawName);
    if (partId) onSelectPartFace(partId, faceId);
  };

  return (
    <>
      <group ref={groupRef} onClick={handleClick} />
      <OrbitControls ref={controlsRef} enablePan makeDefault />
    </>
  );
}

export interface ConceptViewportProps {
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
export function ConceptViewport({
  widthMm = 1800,
  heightMm = 450,
  depthMm = 50,
  wallWidthMm,
  wallHeightMm,
  materialColor = '#cbd5e1',
  metallic = 0.75,
  roughness = 0.28,
  ledColorHex = '#fde68a',
}: ConceptViewportProps) {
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

export function CadViewport({
  glbBytes = null,
  selectedPartId = null,
  selectedFaceId = null,
  cameraPreset = 'three_quarter',
  presetTrigger = 0,
  onSelectPartFace,
}: CadViewportProps) {
  return (
    <Canvas camera={{ position: [1.5, 1.0, 1.8], fov: 42, near: 0.01, far: 1000 }} aria-hidden>
      <color attach="background" args={['#0f1115']} />
      <ambientLight intensity={0.65} />
      <hemisphereLight args={['#dce6ff', '#252936', 0.6]} />
      <directionalLight position={[4, 6, 5]} intensity={1.35} />
      <directionalLight position={[-4, 2, -3]} intensity={0.5} />
      <Grid
        args={[12, 12]}
        cellSize={0.25}
        sectionSize={1}
        cellColor="#232836"
        sectionColor="#3e475e"
        fadeDistance={16}
        infiniteGrid
      />
      {glbBytes ? (
        <LoadedModel
          glbBytes={glbBytes}
          selectedPartId={selectedPartId}
          selectedFaceId={selectedFaceId}
          cameraPreset={cameraPreset}
          presetTrigger={presetTrigger}
          onSelectPartFace={onSelectPartFace}
        />
      ) : (
        <OrbitControls enablePan makeDefault />
      )}
    </Canvas>
  );
}

export type ViewportProps =
  ({ mode: 'concept' } & ConceptViewportProps) | ({ mode?: 'cad' } & CadViewportProps);

export default function Viewport(props: ViewportProps) {
  return props.mode === 'concept' ? <ConceptViewport {...props} /> : <CadViewport {...props} />;
}
