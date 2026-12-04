import { OrbitControls, Grid } from '@react-three/drei';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type CameraPreset = 'three_quarter' | 'front' | 'top' | 'side' | 'fit';

export interface ViewportProps {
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

export default function Viewport({
  glbBytes = null,
  selectedPartId = null,
  selectedFaceId = null,
  cameraPreset = 'three_quarter',
  presetTrigger = 0,
  onSelectPartFace,
}: ViewportProps) {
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
