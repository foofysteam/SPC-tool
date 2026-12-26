import { z } from 'zod';
import { fabricationSpecSchema } from './fabrication';

export const finishes = {
  'Powder black': '#303e40',
  'Frosted opal': '#e9f0e6',
  'Brushed silver': '#b6c3c6',
  'Satin brass': '#cd9955',
  'Bottle green': '#227369',
  'Signal red': '#c84430',
};
export const materials = [
  'Aluminum Sheet (5052/3003)',
  'Cast Acrylic (Frosted Opal)',
  'Stainless Steel 304',
  'Brass C260',
  'PVC foam board',
];
export const names = ['Lightbox cabinet', 'Acrylic diffuser face'];
export const dimensions = {
  width: ['Width', 100, 3000],
  height: ['Height', 80, 2000],
  depth: ['Overall depth', 10, 400],
  inset: ['Face inset', 2, 200],
  faceDepth: ['Face depth', 1, 80],
} as const;
export type Dimension = keyof typeof dimensions;
export const axes = Object.keys(dimensions) as Dimension[];
function size(key: Dimension) {
  const [label, min, max] = dimensions[key];
  return z
    .number()
    .min(min, `${label}: minimum ${min} mm.`)
    .max(max, `${label}: maximum ${max} mm.`);
}
const part = z.strictObject({
  finish: z.enum(Object.keys(finishes) as (keyof typeof finishes)[]),
  spec: fabricationSpecSchema.refine(
    (s) => s.stock !== null,
    'Enter stock material and thickness.',
  ),
});
export const designSchema = z
  .strictObject({
    width: size('width'),
    height: size('height'),
    depth: size('depth'),
    inset: size('inset'),
    faceDepth: size('faceDepth'),
    parts: z.tuple([part, part]),
  })
  .refine((d) => d.faceDepth < d.depth, 'Face depth must be less than overall depth.')
  .refine(
    (d) => Math.min(d.width, d.height) - 2 * d.inset >= 20,
    'Reduce inset to leave at least 20 mm of face.',
  );

export type Design = z.infer<typeof designSchema>;
export type Snapshot = { design: Design; revision: number; scope: string };
export const sample: Design = {
  width: 600,
  height: 288,
  depth: 78,
  inset: 24,
  faceDepth: 12,
  parts: [
    {
      finish: 'Powder black',
      spec: {
        stock: materials[0],
        thicknessMm: 2,
        screws: { mode: 'specified', size: 'M4 pan head', lengthMm: 16, count: 6 },
      },
    },
    {
      finish: 'Frosted opal',
      spec: { stock: materials[1], thicknessMm: 5, screws: { mode: 'none' } },
    },
  ],
};

// Same XZ profile as the desktop Halo sample, scaled 1.2×. Web coordinates use Y up, +Z front.
export function shapes(d: Design) {
  return d.parts.map(({ finish }, index) => {
    const inset = index ? d.inset : 0;
    const width = d.width - 2 * inset,
      height = d.height - 2 * inset;
    const depth = index ? d.faceDepth : d.depth - d.faceDepth;
    return {
      name: names[index],
      color: finishes[finish],
      width,
      height,
      depth,
      z: index ? d.depth / 2 - d.faceDepth : -d.depth / 2,
      radius: Math.min(index ? 7.2 : 12, width / 2, height / 2),
    };
  });
}
