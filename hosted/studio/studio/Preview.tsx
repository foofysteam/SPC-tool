'use client';

import { useEffect, useRef, useState } from 'react';
import {
  DirectionalLight,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { lightbox, dispose } from './mesh';
import type { Design } from './model';
import { Drawing } from './drawing';

const views = { '3/4': [0.56, 0.38, 1], Front: [0, 0, 1], Top: [0, 1, 0.0001], Side: [1, 0, 0] };

export function Preview({ design, revision }: { design: Design; revision: number }) {
  const [view, setView] = useState<keyof typeof views | null>('3/4');
  const [exploded, setExploded] = useState(false);
  const [failed, setFailed] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const draw = useRef<((design: Design, exploded: boolean) => void) | null>(null);
  const orient = useRef<((v: keyof typeof views) => void) | null>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent || failed) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    parent.appendChild(renderer.domElement);
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.minZoom = 0.35;
    controls.maxZoom = 5;
    const lamp = new DirectionalLight(0xfffcf1, 2.05);
    lamp.position.set(-1, 2, 3);
    const rim = new DirectionalLight(0x91ccf6, 1.1);
    rim.position.set(3, 1, -1);
    scene.add(lamp, rim, new HemisphereLight(0xeaffff, 0x91aaa8, 1.5));
    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);
    controls.addEventListener('start', () => setView(null));
    let group: ReturnType<typeof lightbox> | undefined;
    let size = new Vector3(1, 1, 1);
    function frame() {
      if (!parent) return;
      const w = Math.max(1, parent.clientWidth),
        h = Math.max(1, parent.clientHeight);
      renderer.setSize(w, h, false);
      // Fit the projected envelope even for a deep, narrow cabinet in top or side view.
      const projected = (column: number) => {
        const axis = new Vector3().setFromMatrixColumn(camera.matrixWorld, column);
        return Math.abs(axis.x) * size.x + Math.abs(axis.y) * size.y + Math.abs(axis.z) * size.z;
      };
      const half = Math.max((projected(0) * h) / w, projected(1)) * 0.72;
      camera.top = half;
      camera.bottom = -half;
      camera.left = (-half * w) / h;
      camera.right = -camera.left;
      camera.updateProjectionMatrix();
      render();
    }
    orient.current = (v) => {
      camera.position.fromArray(views[v]).normalize().multiplyScalar(8);
      camera.zoom = 1;
      controls.update();
      camera.updateMatrixWorld();
      frame();
    };
    orient.current('3/4');
    draw.current = (design, expanded) => {
      if (group) {
        scene.remove(group);
        dispose(group);
      }
      group = lightbox(design, expanded);
      scene.add(group);
      size = new Vector3(
        design.width,
        design.height,
        design.depth + (expanded ? 0.17 * Math.max(design.width, design.height) : 0),
      ).multiplyScalar(0.001);
      frame();
    };
    const observer = new ResizeObserver(frame);
    observer.observe(parent);
    renderer.domElement.addEventListener('webglcontextlost', () => setFailed(true));
    return () => {
      observer.disconnect();
      controls.dispose();
      draw.current = null;
      orient.current = null;
      if (group) dispose(group);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [failed]);
  useEffect(() => {
    draw.current?.(design, exploded);
  }, [design, exploded]);
  if (failed)
    return (
      <>
        <p role="status">3D is unavailable in this browser. Showing a live drawing instead.</p>
        <Drawing design={design} revision={revision} />
      </>
    );
  return (
    <>
      <div className="toolbar">
        <div className="views">
          {(Object.keys(views) as (keyof typeof views)[]).map((v) => (
            <button
              type="button"
              key={v}
              aria-pressed={view === v}
              onClick={() => {
                orient.current?.(v);
                setView(v);
              }}
            >
              {v}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="explode"
          aria-pressed={exploded}
          onClick={() => setExploded(!exploded)}
        >
          {exploded ? 'Assemble' : 'Explode view'}
        </button>
      </div>
      <div className="stage">
        <div
          className="canvas"
          ref={host}
          role="img"
          aria-label={`Interactive lightbox, ${design.width} by ${design.height} by ${design.depth} mm`}
        />
        <span className="axis">
          W {design.width} &nbsp; H {design.height} &nbsp; D {design.depth} mm
        </span>
        <span className="hint">
          {exploded ? 'Exploded preview only' : 'Drag to orbit · Scroll to zoom'}
        </span>
      </div>
    </>
  );
}
