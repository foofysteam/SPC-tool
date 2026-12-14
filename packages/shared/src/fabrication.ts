import { z } from 'zod';

// A stock request is written on a drawing, never interpreted as a CAD operation.
// Restrict labels to single-line characters supported by all three plotters.
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ./,+()#'":_-]*$/);
export const stockThicknessSchema = z.number().positive().max(1000);
export const screwSpecSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('unspecified') }).strict(),
  z.object({ mode: z.literal('none') }).strict(),
  z
    .object({
      mode: z.literal('specified'),
      size: label(24),
      count: z.number().int().min(1).max(9999),
      lengthMm: z.number().positive().max(1000),
    })
    .strict(),
]);
export type ScrewSpec = z.infer<typeof screwSpecSchema>;

export const fabricationSpecSchema = z
  .object({
    stock: label(40).nullable(),
    thicknessMm: stockThicknessSchema.nullable(),
    screws: screwSpecSchema,
  })
  .strict()
  .refine(
    ({ stock, thicknessMm }) => (stock === null) === (thicknessMm === null),
    'Specify both stock and thickness or leave both unspecified.',
  );
export type FabricationSpec = z.infer<typeof fabricationSpecSchema>;

export function formatScrews(screws: ScrewSpec): string {
  switch (screws.mode) {
    case 'unspecified':
      return 'Screws not specified';
    case 'none':
      return 'No screws';
    case 'specified':
      return `${screws.count} × ${screws.size} · ${screws.lengthMm} mm long`;
  }
}
