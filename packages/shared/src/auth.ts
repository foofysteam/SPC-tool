import { z } from 'zod';
import { ROLES } from './roles';
import type { Role } from './roles';

export const roleSchema = z.enum(ROLES);

export const loginRequestSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(256),
  deviceId: z.string().min(8).max(128),
  deviceName: z.string().max(120).optional(),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(20).max(512),
  deviceId: z.string().min(8).max(128),
});
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(12).max(256),
});

export const logoutRequestSchema = z.object({
  refreshToken: z.string().min(20).max(512),
});

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  orgId: string | null;
  disabled: boolean;
  mustChangePassword: boolean;
  expiresAt: string | null;
  maxDevices: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  user: PublicUser;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
