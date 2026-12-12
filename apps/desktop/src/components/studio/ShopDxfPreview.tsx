import { useEffect, useRef, useState } from 'react';
import type { CadExportDto } from '@spc/shared';
import type { DxfViewer, LayerInfo } from 'dxf-viewer';

type Props = {
  row: CadExportDto;
  loadBytes: (row: CadExportDto) => Promise<ArrayBuffer>;
};

type Preview =
  | { phase: 'loading' }
  | { phase: 'ready'; layers: LayerInfo[] }
  | { phase: 'error'; message: string };

const LOAD_ERROR = 'Could not load the DXF preview. Retry or download the original file.';
const GRAPHICS_ERROR = 'WebGL is unavailable. Retry the preview or download the original file.';

export function ShopDxfPreview(props: Props) {
  const { row } = props;
  const [preview, setPreview] = useState<Preview>({ phase: 'loading' });
  // Capture the selected row and loader for this attempt; history refreshes or a parent
  // rerender must not reload the same drawing and reset the user's layer choices.
  const [request, setRequest] = useState(() => props);
  const hostRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const viewerRef = useRef<DxfViewer | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let active = true;
    let viewer: DxfViewer | undefined;
    let canvas: HTMLCanvasElement | undefined;
    let url: string | undefined;

    function revokeUrl() {
      if (url === undefined) return;
      URL.revokeObjectURL(url);
      url = undefined;
    }

    function release() {
      revokeUrl();
      if (!viewer) return;
      const renderer = viewer.GetRenderer();
      canvas?.removeEventListener('webglcontextlost', handleContextLoss);
      viewerRef.current = null;
      const current = viewer;
      const currentCanvas = canvas;
      viewer = undefined;
      canvas = undefined;
      try {
        // Disposes the scene, controls, resize observer and any still-running parse worker.
        current.Destroy();
      } catch {
        // Clear() renders during destruction; a lost context must not block recovery.
        renderer?.dispose();
      } finally {
        // Upstream disposes Three's resources but leaves the canvas and its context in place.
        renderer?.forceContextLoss();
        currentCanvas?.remove();
      }
    }

    function fail(message: string) {
      if (!active) return;
      active = false;
      release();
      setPreview({ phase: 'error', message });
    }

    function handleContextLoss() {
      fail(GRAPHICS_ERROR);
    }

    async function open(container: HTMLDivElement) {
      try {
        const { DxfViewer } = await import('dxf-viewer');
        if (!active) return;
        const bytes = await request.loadBytes(request.row);
        if (!active) return;
        viewer = new DxfViewer(container, { autoResize: true, colorCorrection: true });
        if (!viewer.GetRenderer()) {
          fail(GRAPHICS_ERROR);
          return;
        }
        canvas = viewer.GetCanvas();
        canvas.addEventListener('webglcontextlost', handleContextLoss);
        // The worker gets an object URL for already-authorized bytes, never the API URL or token.
        url = URL.createObjectURL(new Blob([bytes], { type: 'application/dxf' }));
        await viewer.Load({
          url,
          workerFactory: () =>
            new Worker(new URL('./shop-dxf.worker.ts', import.meta.url), {
              type: 'module',
            }),
        });
        if (!active) return;
        viewerRef.current = viewer;
        setPreview({ phase: 'ready', layers: Array.from(viewer.GetLayers()) });
      } catch {
        fail(LOAD_ERROR);
      } finally {
        revokeUrl();
      }
    }

    void open(host);
    return () => {
      active = false;
      release();
    };
  }, [request]);

  function showLayer(name: string, visible: boolean) {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.ShowLayer(name, visible);
    setPreview((current) =>
      current.phase !== 'ready'
        ? current
        : {
            phase: 'ready',
            layers: current.layers.map((layer) =>
              layer.name === name ? { ...layer, visible } : layer,
            ),
          },
    );
  }

  return (
    <div className="output-dxf-preview">
      <h4 tabIndex={-1} ref={headingRef}>
        Shop DXF preview
      </h4>
      <p className="output-note">
        Read-only model-space review, not a CNC toolpath or production approval. Text is not shown
        and dashed lines may look solid. Download the DXF to inspect it in CAD.
      </p>
      <div role="status" className="output-status">
        {preview.phase === 'loading' && 'Loading DXF preview…'}
      </div>
      <div
        ref={hostRef}
        className="output-dxf-canvas"
        data-ready={preview.phase === 'ready'}
        hidden={preview.phase === 'error'}
        aria-hidden={preview.phase !== 'ready'}
        role="img"
        aria-label={`DXF model-space drawing: ${row.filename}`}
      />
      {preview.phase === 'error' && (
        <>
          <p role="alert" className="output-alert">
            {preview.message}
          </p>
          <button
            type="button"
            className="output-button output-retry"
            onClick={() => {
              headingRef.current?.focus();
              setPreview({ phase: 'loading' });
              setRequest({ ...props });
            }}
          >
            Retry DXF preview
          </button>
        </>
      )}
      {preview.phase === 'ready' &&
        (preview.layers.length ? (
          <fieldset className="output-dxf-layers">
            <legend>DXF layers</legend>
            <div className="output-dxf-layer-list">
              {preview.layers.map(({ name, displayName, visible }) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={visible}
                    onChange={(event) => showLayer(name, event.target.checked)}
                  />
                  {displayName || name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="output-note">No layers are available in this drawing.</p>
        ))}
    </div>
  );
}
