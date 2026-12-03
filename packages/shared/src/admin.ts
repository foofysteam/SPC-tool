import { z } from 'zod';
import { roleSchema } from './auth';

export const createUserSchema = z.object({
  email: z.string().email().max(254),
  name: z.string().min(1).max(120),
  role: roleSchema,
  orgId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  maxDevices: z.number().int().min(1).max(20).optional(),
  projectIds: z.array(z.string().uuid()).optional(),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().min(1).max(120),
    role: roleSchema,
    disabled: z.boolean(),
    orgId: z.string().uuid().nullable(),
    expiresAt: z.string().datetime().nullable(),
    maxDevices: z.number().int().min(1).max(20),
  })
  .partial();
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const createOrgSchema = z.object({
  name: z.string().min(1).max(120),
  kind: z.enum(['internal', 'client']),
});

export const createProjectSchema = z.object({
  name: z.string().min(1).max(160),
  orgId: z.string().uuid(),
});

export interface OrgDto {
  id: string;
  name: string;
  kind: 'internal' | 'client';
  createdAt: string;
}

export interface ProjectDto {
  id: string;
  name: string;
  orgId: string;
  createdAt: string;
}

export interface IssuedCredential {
  /** One-time generated password; never retrievable again. */
  temporaryPassword: string;
}
