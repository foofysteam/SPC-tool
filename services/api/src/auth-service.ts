import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import type { TokenPair } from '@spc/shared';
import { audit } from './audit';
import type { Config } from './config';
import type { Db } from './db';
import { sessions, users } from './db/schema';
import { AppError, unauthorized } from './errors';
import { hashPassword, verifyPassword } from './security/password';
import {
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from './security/tokens';
import { isSeatActive, toPublicUser, type UserRow } from './users';

export interface AuthContext {
  user: UserRow;
  sessionId: string;
}

// Hash of a throwaway password, verified when the email is unknown so timing does not leak
// which emails exist.
let dummyHashPromise: Promise<string> | null = null;
const dummyHash = () => (dummyHashPromise ??= hashPassword('not-a-real-password'));

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
  ) {}

  private async issueTokens(user: UserRow, sessionId: string, refreshToken: string) {
    const accessToken = await signAccessToken(
      this.config.jwtSecret,
      { userId: user.id, sessionId, role: user.role },
      this.config.accessTokenTtlSeconds,
    );
    const pair: TokenPair = {
      accessToken,
      refreshToken,
      expiresIn: this.config.accessTokenTtlSeconds,
      user: toPublicUser(user),
    };
    return pair;
  }

  async login(input: {
    email: string;
    password: string;
    deviceId: string;
    deviceName?: string;
  }): Promise<TokenPair> {
    const email = input.email.trim().toLowerCase();
    const now = new Date();
    const [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    const invalid = new AppError(401, 'invalid_credentials', 'Invalid email or password');

    if (!user) {
      await verifyPassword(input.password, await dummyHash());
      throw invalid;
    }
    if (user.lockedUntil && user.lockedUntil > now) {
      throw new AppError(429, 'account_locked', 'Too many failed attempts. Try again later.');
    }
    const ok = await verifyPassword(input.password, user.passwordHash);
    if (!ok) {
      const failed = user.failedLogins + 1;
      const lock = failed >= this.config.maxFailedLogins;
      await this.db
        .update(users)
        .set({
          failedLogins: lock ? 0 : failed,
          lockedUntil: lock ? new Date(now.getTime() + this.config.lockoutSeconds * 1000) : null,
        })
        .where(eq(users.id, user.id));
      await audit(this.db, {
        actorId: user.id,
        action: 'auth.login_failed',
        targetType: 'user',
        targetId: user.id,
      });
      throw invalid;
    }
    if (user.disabled) throw new AppError(403, 'account_disabled', 'This account is disabled');
    if (!isSeatActive(user, now)) throw new AppError(403, 'seat_expired', 'This seat has expired');

    const active = await this.db
      .select()
      .from(sessions)
      .where(
        and(eq(sessions.userId, user.id), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)),
      );
    const otherDevices = new Set(
      active.filter((s) => s.deviceId !== input.deviceId).map((s) => s.deviceId),
    );
    if (otherDevices.size >= user.maxDevices) {
      throw new AppError(
        403,
        'device_limit',
        `This credential is already active on ${user.maxDevices} device(s)`,
      );
    }

    // A fresh login on the same device replaces its earlier session.
    await this.db
      .update(sessions)
      .set({ revokedAt: now, revokedReason: 'replaced' })
      .where(
        and(
          eq(sessions.userId, user.id),
          eq(sessions.deviceId, input.deviceId),
          isNull(sessions.revokedAt),
        ),
      );

    const refreshToken = generateRefreshToken();
    const [session] = await this.db
      .insert(sessions)
      .values({
        userId: user.id,
        deviceId: input.deviceId,
        deviceName: input.deviceName ?? null,
        currentTokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(now.getTime() + this.config.refreshTokenTtlSeconds * 1000),
      })
      .returning();
    const [updated] = await this.db
      .update(users)
      .set({ failedLogins: 0, lockedUntil: null, lastLoginAt: now })
      .where(eq(users.id, user.id))
      .returning();
    await audit(this.db, {
      actorId: user.id,
      action: 'auth.login',
      targetType: 'session',
      targetId: session!.id,
      metadata: { deviceId: input.deviceId },
    });
    return this.issueTokens(updated!, session!.id, refreshToken);
  }

  async refresh(input: { refreshToken: string; deviceId: string }): Promise<TokenPair> {
    const now = new Date();
    const hash = hashRefreshToken(input.refreshToken);
    const invalid = unauthorized('Invalid refresh token');

    const [current] = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.currentTokenHash, hash))
      .limit(1);
    if (!current) {
      // A previously rotated token being replayed indicates theft: kill the whole session.
      const [replayed] = await this.db
        .select()
        .from(sessions)
        .where(eq(sessions.previousTokenHash, hash))
        .limit(1);
      if (replayed && !replayed.revokedAt) {
        await this.revokeSession(replayed.id, 'refresh_token_reuse');
        await audit(this.db, {
          actorId: replayed.userId,
          action: 'auth.refresh_reuse_detected',
          targetType: 'session',
          targetId: replayed.id,
        });
      }
      throw invalid;
    }
    if (current.revokedAt || current.expiresAt <= now) throw invalid;
    if (current.deviceId !== input.deviceId) {
      await this.revokeSession(current.id, 'device_mismatch');
      throw invalid;
    }

    const [user] = await this.db.select().from(users).where(eq(users.id, current.userId)).limit(1);
    if (!user || !isSeatActive(user, now)) {
      await this.revokeSession(current.id, 'seat_inactive');
      throw new AppError(403, 'seat_inactive', 'This seat is disabled or expired');
    }

    const next = generateRefreshToken();
    const rotated = await this.db
      .update(sessions)
      .set({
        currentTokenHash: hashRefreshToken(next),
        previousTokenHash: hash,
        lastUsedAt: now,
      })
      .where(and(eq(sessions.id, current.id), eq(sessions.currentTokenHash, hash)))
      .returning({ id: sessions.id });
    if (rotated.length === 0) throw invalid;
    return this.issueTokens(user, current.id, next);
  }

  async logout(refreshToken: string): Promise<void> {
    const hash = hashRefreshToken(refreshToken);
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: 'logout' })
      .where(and(eq(sessions.currentTokenHash, hash), isNull(sessions.revokedAt)));
  }

  /** Validates an access token and re-checks session + seat state in the database. */
  async authenticate(accessToken: string): Promise<AuthContext> {
    let claims;
    try {
      claims = await verifyAccessToken(this.config.jwtSecret, accessToken);
    } catch {
      throw unauthorized('Invalid or expired access token');
    }
    const now = new Date();
    const [row] = await this.db
      .select({ user: users, session: sessions })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, claims.sessionId))
      .limit(1);
    if (!row || row.user.id !== claims.userId || row.session.revokedAt) {
      throw unauthorized('Session is no longer valid');
    }
    if (!isSeatActive(row.user, now)) throw unauthorized('Seat is disabled or expired');
    return { user: row.user, sessionId: row.session.id };
  }

  async changePassword(ctx: AuthContext, currentPassword: string, newPassword: string) {
    if (!(await verifyPassword(currentPassword, ctx.user.passwordHash))) {
      throw new AppError(400, 'invalid_credentials', 'Current password is incorrect');
    }
    if (currentPassword === newPassword) {
      throw new AppError(400, 'weak_password', 'New password must differ from the current one');
    }
    await this.db
      .update(users)
      .set({ passwordHash: await hashPassword(newPassword), mustChangePassword: false })
      .where(eq(users.id, ctx.user.id));
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: 'password_changed' })
      .where(
        and(
          eq(sessions.userId, ctx.user.id),
          ne(sessions.id, ctx.sessionId),
          isNull(sessions.revokedAt),
        ),
      );
    await audit(this.db, {
      actorId: ctx.user.id,
      action: 'auth.password_changed',
      targetType: 'user',
      targetId: ctx.user.id,
    });
  }

  async revokeSession(sessionId: string, reason: string) {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }

  async revokeAllForUser(userId: string, reason: string) {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  }
}
