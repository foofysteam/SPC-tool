import {
  Bvh,
  CameraControls,
  GizmoHelper,
  GizmoViewport,
  Grid,
  Line,
  OrbitControls,
} from '@react-three/drei';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { cadPreviewDistanceMm, snapCadMeshPoint } from './cad-mesh-measurement';

export type CameraPreset = 'three_quarter' | 'front' | 'top' | 'side' | 'fit';
type MeshMeasurement = number | 'first' | 'miss' | null;

export interface CadViewportProps {
  glbBytes?: ArrayBuffer | null;
  selectedPartId?: string | null;
  selectedFaceId?: string | null;
  cameraPreset?: CameraPreset;
  presetTrigger?: number;
  onSelectPartFace?: (partId: string, faceId: string | null) => void;
  measuring?: boolean;
  measureTarget?: { x: number; y: number };
  onMeasure?: (state: MeshMeasurement) => void;
  onReady?: (ready: boolean) => void;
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
  measuring: boolean;
  measureTarget?: CadViewportProps['measureTarget'];
  onMeasure?: CadViewportProps['onMeasure'];
  onReady?: CadViewportProps['onReady'];
}

function LoadedModel({
  glbBytes,
  selectedPartId,
  selectedFaceId,
  cameraPreset,
  presetTrigger,
  onSelectPartFace,
  measuring,
  measureTarget,
  onMeasure,
  onReady,
}: LoadedModelProps) {
  const aspect = useThree(({ size }) => size.width / Math.max(1, size.height));
  const camera = useThree(({ camera }) => camera);
  const controlsRef = useRef<ComponentRef<typeof CameraControls> | null>(null);
  const [sceneObj, setSceneObj] = useState<THREE.Group | null>(null);
  const [points, setPoints] = useState<THREE.Vector3[]>([]);
  const previous = useRef<THREE.Vector3 | null>(null);
  const lastMeasureTarget = useRef<CadViewportProps['measureTarget']>(undefined);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!measuring) {
      previous.current = null;
      setPoints([]);
    }
  }, [measuring]);

  useEffect(() => {
    if (!sceneObj) return;
    onReady?.(true);
    return () => onReady?.(false);
  }, [onReady, sceneObj]);

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;
    const loader = new GLTFLoader();
    const copy = glbBytes.slice(0);
    loader.parse(
      copy,
      '',
      (gltf) => {
        const release = modelDisposer(gltf.scene);
        if (cancelled) release();
        else {
          // Worker vertices keep OCCT's Z-up coordinates. Rotate only the
          // preview so Front/Top/Side match the drawing's projection axes.
          gltf.scene.rotateX(-Math.PI / 2);
          gltf.scene.updateMatrixWorld(true);
          dispose = release;
          setSceneObj(gltf.scene);
        }
      },
      () => {
        if (!cancelled) setLoadError(true);
      },
    );
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [glbBytes]);

  useEffect(() => {
    const restore: (() => void)[] = [];
    sceneObj?.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || !(child.material instanceof THREE.MeshStandardMaterial))
        return;
      const { partId, faceId } = parseNodeIdentity(child.name || child.parent?.name || '');
      const isFace = !!selectedFaceId && faceId === selectedFaceId && partId === selectedPartId;
      const isPart = !selectedFaceId && partId === selectedPartId;
      if (!isFace && !isPart) return;
      const base = child.material;
      const highlight = base.clone();
      highlight.emissive.set(isFace ? '#6c8cff' : '#4a6cf7');
      highlight.emissiveIntensity = isFace ? 0.45 : 0.22;
      child.material = highlight;
      restore.push(() => {
        child.material = base;
        highlight.dispose();
      });
    });
    return () => restore.forEach((cleanup) => cleanup());
  }, [sceneObj, selectedPartId, selectedFaceId]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!sceneObj || !controls || !Number.isFinite(aspect) || aspect <= 0) return;
    const box = new THREE.Box3().setFromObject(sceneObj);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const vertical = THREE.MathUtils.degToRad(42 / 2);
    const limiting = Math.min(vertical, Math.atan(Math.tan(vertical) * aspect));
    const dist = Math.max(0.03, (sphere.radius * 1.15) / Math.sin(limiting));
    const center = sphere.center;

    let offset = new THREE.Vector3(0.8, 0.55, 1.0).normalize().multiplyScalar(dist);
    if (cameraPreset === 'front') {
      offset = new THREE.Vector3(0, 0, dist);
    } else if (cameraPreset === 'top') {
      offset = new THREE.Vector3(0, dist, dist * 0.0001);
    } else if (cameraPreset === 'side') {
      offset = new THREE.Vector3(dist, 0, 0);
    }

    const position = center.clone().add(offset);
    void controls.setLookAt(position.x, position.y, position.z, center.x, center.y, center.z, true);
  }, [sceneObj, cameraPreset, presetTrigger, aspect]);

  const measure = useCallback(
    (hit: THREE.Vector3 | { x: number; y: number; z: number }, mesh: THREE.Mesh) => {
      const snapped = snapCadMeshPoint(mesh, hit);
      if (!snapped) {
        onMeasure?.('miss');
        return;
      }
      if (!previous.current) {
        previous.current = snapped;
        setPoints([snapped]);
        onMeasure?.('first');
      } else {
        setPoints([previous.current, snapped]);
        onMeasure?.(cadPreviewDistanceMm(previous.current, snapped));
        previous.current = null;
      }
    },
    [onMeasure],
  );

  useEffect(() => {
    if (!measuring || !measureTarget || !sceneObj || lastMeasureTarget.current === measureTarget)
      return;
    lastMeasureTarget.current = measureTarget;
    const raycaster = new THREE.Raycaster();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(
      new THREE.Vector2(measureTarget.x * 2 - 1, 1 - measureTarget.y * 2),
      camera as unknown as THREE.Camera,
    );
    const hit = raycaster
      .intersectObject(sceneObj, true)
      .find(({ object }) => object instanceof THREE.Mesh);
    if (hit && hit.object instanceof THREE.Mesh) measure(hit.point, hit.object);
    else onMeasure?.('miss');
  }, [camera, measure, measureTarget, measuring, onMeasure, sceneObj]);

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const obj = e.object;
    if (measuring) {
      if (!(obj instanceof THREE.Mesh) || e.delta > 4) return;
      measure(e.point, obj);
      return;
    }
    const rawName = obj.name || obj.parent?.name || '';
    if (!rawName || !onSelectPartFace) return;
    const { partId, faceId } = parseNodeIdentity(rawName);
    if (partId) onSelectPartFace(partId, faceId);
  };

  if (loadError) throw new Error('The saved CAD model could not be decoded.');

  return (
    <>
      {sceneObj && (
        <Bvh firstHitOnly indirect>
          <group onClick={handleClick}>
            <primitive object={sceneObj} />
          </group>
        </Bvh>
      )}
      {measuring && points.length === 2 && (
        <Line
          points={points.map((point) => point.toArray())}
          color="#e5f5a1"
          lineWidth={2}
          depthTest={false}
          raycast={() => null}
        />
      )}
      <CameraControls ref={controlsRef} makeDefault />
      <GizmoHelper alignment="top-right" margin={[55, 52]}>
        <GizmoViewport labels={['X', 'Z', '−Y']} labelColor="#172221" axisHeadScale={0.85} />
      </GizmoHelper>
    </>
  );
}

function modelDisposer(scene: THREE.Group) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    geometries.add(child.geometry as THREE.BufferGeometry);
    for (const material of Array.isArray(child.material) ? child.material : [child.material])
      materials.add(material);
  });
  return () => {
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
  };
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
  measuring = false,
  measureTarget,
  onMeasure,
  onReady,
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
          measuring={measuring}
          measureTarget={measureTarget}
          onMeasure={onMeasure}
          onReady={onReady}
        />
      ) : (
        <CameraControls makeDefault />
      )}
    </Canvas>
  );
}

export type ViewportProps =
  ({ mode: 'concept' } & ConceptViewportProps) | ({ mode?: 'cad' } & CadViewportProps);

export default function Viewport(props: ViewportProps) {
  return props.mode === 'concept' ? <ConceptViewport {...props} /> : <CadViewport {...props} />;
}
