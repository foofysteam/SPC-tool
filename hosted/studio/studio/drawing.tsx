import { formatScrews } from './fabrication';
import { shapes, type Design } from './model';

// Draw the same two profiles as the mesh. React escapes every user-provided text cell.
export function Drawing({ design, revision }: { design: Design; revision: number }) {
  const { width, height, depth } = design;
  const parts = shapes(design);
  const scale = Math.min(940 / (width + depth), 330 / height);
  const left = (1200 - (width + depth) * scale - 110) / 2;
  const top = 295 - (height * scale) / 2;
  const side = left + width * scale + 110;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1200 800"
      width="1200"
      height="800"
      role="img"
      aria-label="Lightbox front and side drawing with parts schedule"
      fontFamily="Arial, sans-serif"
      fontSize="17"
      fill="#173e37"
    >
      <rect width="1200" height="800" fill="white" />
      <text x="40" y="52" fontSize="30" fontWeight="bold">
        Harbour House / Halo lightbox
      </text>
      <text x="1160" y="50" textAnchor="end">
        Review only · {revision ? `Revision ${revision}` : 'Sample'} · mm · Not to scale
      </text>
      <path d="M40 76 H1160 M40 543 H1160" stroke="#548476" />
      {parts.map((p, i) => (
        <g key={p.name} fill={p.color} stroke="#214640" strokeWidth="1.5">
          <rect
            x={left + ((width - p.width) * scale) / 2}
            y={top + ((height - p.height) * scale) / 2}
            width={p.width * scale}
            height={p.height * scale}
            rx={p.radius * scale}
          />
          <rect
            x={side + (depth / 2 - p.z - p.depth) * scale}
            y={top + ((height - p.height) * scale) / 2}
            width={p.depth * scale}
            height={p.height * scale}
          />
          <title>
            {p.name}: {p.width} × {p.height} × {p.depth} mm
          </title>
        </g>
      ))}
      <text textAnchor="middle" x={left + (width * scale) / 2} y="112">
        Front
      </text>
      <text textAnchor="middle" x={side + (depth * scale) / 2} y="112">
        Side
      </text>
      <text x="600" y="511" textAnchor="middle">
        Width {width} · Height {height} · Overall depth {depth} · Inset {design.inset} · Face depth{' '}
        {design.faceDepth}
      </text>
      {['Part', 'Stock / thickness', 'Screws', 'Finish'].map((label, i) => (
        <text key={label} x={[40, 258, 665, 1004][i]} y="581" fontWeight="bold">
          {label}
        </text>
      ))}
      {design.parts.map(({ spec, finish }, i) => (
        <g key={i} transform={`translate(0 ${620 + 52 * i})`} fontSize="15">
          <text x="40">{parts[i].name}</text>
          <text x="258">{spec.stock}</text>
          <text x="258" y="18">
            {spec.thicknessMm} mm
          </text>
          <text x="665">
            {spec.screws.mode === 'specified'
              ? `${spec.screws.count} × ${spec.screws.size}`
              : formatScrews(spec.screws)}
          </text>
          {spec.screws.mode === 'specified' && (
            <text x="665" y="18">
              {spec.screws.lengthMm} mm long
            </text>
          )}
          <text x="1004">{finish}</text>
        </g>
      ))}
      <path d="M40 715 H1160" stroke="#548476" />
      <text x="40" y="758">
        Sample mesh · Stock and screws are notes only. No fasteners modeled. Fit, strength and
        fabrication not verified.
      </text>
    </svg>
  );
}

export function download(blob: Blob, revision: number, extension: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `halo-lightbox-${revision ? `r${revision}` : 'sample'}.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
