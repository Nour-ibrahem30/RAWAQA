/**
 * auth.service.ts — PostgreSQL/Prisma implementation
 * Migrated from Mongoose. Business logic is identical.
 * All DB access goes through userRepository (Prisma-backed).
 */
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  getRefreshTokenExpiryMs,
  IAccessTokenPayload,
  IRefreshTokenPayload,
} from '../utils/jwt';
import { env } from '../config/env';
import { verifyGoogleIdToken, GoogleIdTokenPayload } from '../lib/google-id-token';
import { consumeGoogleChallenge } from './auth-challenge.service';
import { generateNumericOtp, hashOtp, otpMatches } from '../lib/otp';
import { logError, logInfo, logWarn } from '../config/logger';
import { hashRefreshToken, verifyRefreshTokenHash } from '../lib/refresh-token-hash';
import { userRepository } from '../repositories/user.repository';
import { smsService }   from './sms.service';
import { emailService } from './email.service';
import { OtpPurpose }   from '../generated/prisma/client';
import type { User, RefreshSession, OtpToken } from '../generated/prisma/client';

// ---------------------------------------------------------------------------
// Device / auth types (kept identical to the Mongoose version)
// ---------------------------------------------------------------------------
export interface IDeviceInfo {
  userAgent?: string;
  ip?: string;
  platform?: string;
  browser?: string;
}

export interface IAuthResponse {
  user: {
    id:        string;
    email:     string;
    firstName: string;
    lastName:  string;
    role:      string;
    avatar?:   string;
  };
  accessToken:  string;
  refreshToken: string;
}

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------
export const registerUser = async (data: {
  email:     string;
  password:  string;
  firstName: string;
  lastName:  string;
  phone?:    string;
}): Promise<User> => {
  const existing = await userRepository.findByEmail(data.email);
  if (existing) throw new Error('User with this email already exists');

  // Hash password before passing to repository (no Mongoose pre-save hook in Prisma)
  const hashedPassword = await bcrypt.hash(data.password, env.BCRYPT_ROUNDS || 10);

  const user = await userRepository.create({
    email:      data.email.toLowerCase(),
    password:   hashedPassword,
    firstName:  data.firstName,
    lastName:   data.lastName,
    phone:      data.phone,
    role:       'customer' as any,
    authProvider: 'local' as any,
  });

  logInfo('User registered successfully', { userId: user.id });
  return user;
};

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
export const loginUser = async (
  email:      string,
  password:   string,
  deviceInfo?: IDeviceInfo
): Promise<IAuthResponse> => {
  // findByEmail does NOT select password — we need a raw Prisma query with password
  const user = await userRepository.findByEmailWithPassword(email);

  if (!user) throw new Error('Invalid email or password');
  if (!user.isActive) throw new Error('Account is deactivated');
  if (!user.password) throw new Error('Invalid email or password');

  const isValid = await bcrypt.compare(password, user.password);
  if (!isValid) throw new Error('Invalid email or password');

  // Update last login
  await userRepository.update(user.id, { lastLoginAt: new Date() });

  // Enforce session limit
  const sessionCount = await userRepository.countActiveSessions(user.id);
  if (sessionCount >= (env.MAX_ACTIVE_SESSIONS_PER_USER || 5)) {
    await userRepository.revokeOldestSession(user.id);
    logInfo('Revoked oldest session due to limit', { userId: user.id });
  }

  const tokens = await generateUserTokens(user, deviceInfo);

  logInfo('User logged in successfully', { userId: user.id });

  return {
    user: {
      id:        user.id,
      email:     user.email,
      firstName: user.firstName,
      lastName:  user.lastName,
      role:      user.role,
    },
    ...tokens,
  };
};

// ---------------------------------------------------------------------------
// Google Auth — verified ID token only
// ---------------------------------------------------------------------------
// The credential MUST be a Google ID token (JWT). It is verified cryptographically
// (RS256 signature against Google's JWKS, issuer, audience = GOOGLE_CLIENT_ID,
// expiry, email_verified === true) before any claim is trusted. There are no
// fallbacks: access tokens, tokeninfo/userinfo lookups and unsigned decoding were
// removed because they cannot prove the token was issued for this application.
//
// Replay / login-CSRF protection: the token must carry a `nonce` claim that was
// issued by POST /auth/google/nonce to THIS browser (binding secret in an httpOnly
// cookie). The challenge is consumed atomically, so each nonce works once.
// Set GOOGLE_NONCE_REQUIRED=false only for a staged rollout (frontend first).
export interface GoogleAuthOptions {
  /** Browser binding secret from the rawaqa_g_bind cookie. */
  bindingSecret?: string;
}

/** Sign-in found a local account that must be linked explicitly (F-07). */
export class GoogleLinkRequiredError extends Error {
  readonly code = 'GOOGLE_LINK_REQUIRED';
  constructor(public readonly reason: string) {
    super('An account with this email already exists. Sign in with your password, then link Google from your account.');
    this.name = 'GoogleLinkRequiredError';
  }
}

/**
 * Google is authoritative for the address only for @gmail.com accounts, or
 * Workspace accounts (hd present) with email_verified (Google: "Verify the
 * Google ID token on your server side", Cases where Google is authoritative).
 */
export function isGoogleAuthoritative(payload: Pick<GoogleIdTokenPayload, 'email' | 'email_verified' | 'hd'>): boolean {
  const email = (payload.email || '').toLowerCase();
  if (payload.email_verified !== true) return false;
  return email.endsWith('@gmail.com') || (typeof payload.hd === 'string' && payload.hd.length > 0);
}

export type GoogleLinkDecision =
  | { action: 'link' }
  | { action: 'link_and_reset' }
  | { action: 'reject'; reason: string };

/**
 * Account-linking policy for a Google sign-in whose `sub` is unknown but whose
 * email matches an existing account (F-07):
 *  - account already linked to another Google subject -> reject (conflict)
 *  - Google NOT authoritative for the address          -> reject; the owner
 *    must sign in with the password and link explicitly
 *  - authoritative + local email verified              -> link
 *  - authoritative + local email NOT verified          -> link, clear the
 *    local password and revoke its sessions (pre-account-takeover defense)
 */
export function decideGoogleLink(
  existing: Pick<User, 'googleId' | 'isEmailVerified'>,
  payload: Pick<GoogleIdTokenPayload, 'email' | 'email_verified' | 'hd' | 'sub'>
): GoogleLinkDecision {
  if (existing.googleId && existing.googleId !== payload.sub) return { action: 'reject', reason: 'linked_to_other_google_account' };
  if (!isGoogleAuthoritative(payload)) return { action: 'reject', reason: 'google_not_authoritative_for_email' };
  return existing.isEmailVerified ? { action: 'link' } : { action: 'link_and_reset' };
}

/**
 * Explicit linking (F-07): the caller is already authenticated (password
 * session) and presents a fresh, nonce-bound Google ID token.
 */
export const linkGoogleAccount = async (
  userId: string,
  credential: string,
  options: GoogleAuthOptions = {}
): Promise<{ linked: true }> => {
  const clientIds = (env.GOOGLE_CLIENT_ID || '').split(',').map((c) => c.trim()).filter(Boolean);
  if (clientIds.length === 0) throw new Error('Google sign-in is not configured');
  let payload: GoogleIdTokenPayload;
  try {
    payload = await verifyGoogleIdToken(credential, { clientIds });
  } catch (err) {
    logError('Google ID token verification failed (link)', new Error(err instanceof Error ? err.message : 'unknown'));
    throw new Error('Invalid or expired Google token');
  }
  if (env.GOOGLE_NONCE_REQUIRED) {
    if (!payload.nonce || !(await consumeGoogleChallenge(payload.nonce, options.bindingSecret || ''))) {
      throw new Error('Invalid or expired Google token');
    }
  }
  const other = await userRepository.findByGoogleId(payload.sub);
  if (other && other.id !== userId) throw new Error('Invalid Google account: conflict with an existing account');
  if (other && other.id === userId) return { linked: true };
  const linked = await userRepository.linkGoogleIdentity(userId, payload.sub, { clearPassword: false });
  if (!linked) throw new Error('Invalid Google account: conflict with an existing account');
  logInfo('Google identity linked explicitly', { userId });
  return { linked: true };
};

export const googleAuth = async (
  credential: string,
  deviceInfo?: IDeviceInfo,
  options: GoogleAuthOptions = {}
): Promise<IAuthResponse> => {
  if (!credential || typeof credential !== 'string') {
    throw new Error('Google credential token is required');
  }

  const clientIds = (env.GOOGLE_CLIENT_ID || '').split(',').map((c) => c.trim()).filter(Boolean);
  if (clientIds.length === 0) {
    logError('Google sign-in rejected: GOOGLE_CLIENT_ID is not configured', new Error('GOOGLE_CLIENT_ID missing'));
    throw new Error('Google sign-in is not configured');
  }

  let googlePayload: GoogleIdTokenPayload;
  try {
    googlePayload = await verifyGoogleIdToken(credential, { clientIds });
  } catch (err) {
    // Log the reason only. Never log the credential.
    logError('Google ID token verification failed', new Error(err instanceof Error ? err.message : 'unknown'));
    throw new Error('Invalid or expired Google token');
  }

  if (env.GOOGLE_NONCE_REQUIRED) {
    if (!googlePayload.nonce) {
      logError('Google sign-in rejected: token has no nonce', new Error('nonce missing'));
      throw new Error('Invalid or expired Google token');
    }
    const consumed = await consumeGoogleChallenge(googlePayload.nonce, options.bindingSecret || '');
    if (!consumed) {
      logError('Google sign-in rejected: nonce unknown, expired, reused or bound to another browser', new Error('challenge rejected'));
      throw new Error('Invalid or expired Google token');
    }
  }

  const email     = googlePayload.email.toLowerCase().trim();
  const googleId  = googlePayload.sub;
  const firstName = googlePayload.given_name || googlePayload.name?.split(' ')[0] || 'User';
  const lastName  = googlePayload.family_name ||
    (googlePayload.name ? googlePayload.name.split(' ').slice(1).join(' ') : '') ||
    'Customer';

  // The Google subject (`sub`) is the provider identity. Email is only used to
  // decide whether an EXISTING local account may be linked (F-07).
  let user = await userRepository.findByGoogleId(googleId);

  if (!user) {
    const byEmail = await userRepository.findByEmail(email);
    if (byEmail) {
      const decision = decideGoogleLink(byEmail, googlePayload);
      if (decision.action === 'reject') {
        logWarn('Google sign-in did not link an existing account', { userId: byEmail.id, reason: decision.reason });
        if (decision.reason === 'linked_to_other_google_account') {
          throw new Error('Invalid Google account: conflict with an existing account');
        }
        throw new GoogleLinkRequiredError(decision.reason);
      }
      if (!byEmail.isActive) throw new Error('Account is deactivated');
      const linked = await userRepository.linkGoogleIdentity(byEmail.id, googleId, {
        // Claiming an UNVERIFIED local account: whoever set its password never
        // proved the mailbox, so drop that password and every session.
        clearPassword: decision.action === 'link_and_reset',
      });
      if (!linked) {
        logError('Google account conflict', new Error('account already linked to a Google identity'), { userId: byEmail.id });
        throw new Error('Invalid Google account: conflict with an existing account');
      }
      if (decision.action === 'link_and_reset') {
        await userRepository.revokeAllUserSessions(byEmail.id);
      }
      logInfo('Google identity linked to existing account', { userId: byEmail.id, mode: decision.action });
      user = await userRepository.findById(byEmail.id);
      if (!user) throw new Error('User not found or inactive');
    } else {
      try {
        user = await userRepository.create({
          email,
          googleId,
          authProvider:    'google' as any,
          firstName,
          lastName,
          isEmailVerified: true,
          role:            'customer' as any,
          isActive:        true,
        } as any);
        logInfo('New user registered via Google Auth', { userId: user.id });
      } catch (err) {
        // Concurrent first sign-in for the same Google account (unique email /
        // googleId): the other request created it; use that row.
        if ((err as { code?: string })?.code !== 'P2002') throw err;
        user = await userRepository.findByGoogleId(googleId);
        if (!user) throw new Error('Invalid Google account: conflict with an existing account');
      }
    }
  }

  if (!user.isActive) throw new Error('Account is deactivated');
  user = await userRepository.update(user.id, { lastLoginAt: new Date() });

  const tokens = await generateUserTokens(user, deviceInfo);
  logInfo('User logged in via Google Auth', { userId: user.id });

  return {
    user: {
      id:        user.id,
      email:     user.email,
      firstName: user.firstName,
      lastName:  user.lastName,
      role:      user.role,
    },
    ...tokens,
  };
};
// ---------------------------------------------------------------------------
// Token generation
// ---------------------------------------------------------------------------
export const generateUserTokens = async (
  user:        User,
  deviceInfo?: IDeviceInfo
): Promise<{ accessToken: string; refreshToken: string }> => {
  const sessionId = uuidv4();

  const refreshTokenPayload: IRefreshTokenPayload = {
    userId:    user.id,
    sessionId,
  };
  const refreshToken = generateRefreshToken(refreshTokenPayload);
  const tokenHash    = hashRefreshToken(refreshToken);

  const expiresAt = new Date(Date.now() + getRefreshTokenExpiryMs());
  await userRepository.createRefreshSession({
    sessionId,
    userId:     user.id,
    tokenHash,
    deviceInfo: deviceInfo || {},
    expiresAt,
  });

  const accessToken = generateAccessToken({
    userId:    user.id,
    email:     user.email,
    role:      user.role as any,
    sessionId,
  } as IAccessTokenPayload);

  return { accessToken, refreshToken };
};

// ---------------------------------------------------------------------------
// Token refresh with rotation
// ---------------------------------------------------------------------------
export const refreshTokens = async (
  oldRefreshToken: string,
  deviceInfo?:     IDeviceInfo
): Promise<{ accessToken: string; refreshToken: string }> => {
  let decoded: IRefreshTokenPayload;
  try {
    decoded = verifyRefreshToken(oldRefreshToken);
  } catch {
    throw new Error('Invalid or expired refresh token');
  }

  const session = await userRepository.findRefreshSession(decoded.sessionId);
  if (!session) throw new Error('Session not found');

  const isSessionValid = !session.revoked && session.expiresAt > new Date();
  if (!isSessionValid) throw new Error('Session is invalid or expired');

  const isTokenValid = await verifyRefreshTokenHash(oldRefreshToken, session.tokenHash);
  if (!isTokenValid) {
    // Possible replay attack — revoke session immediately
    await userRepository.revokeRefreshSession(decoded.sessionId);
    logError('Refresh token reuse detected', new Error('Token replay attack'), {
      userId:    decoded.userId,
      sessionId: decoded.sessionId,
    });
    throw new Error('Invalid refresh token - session revoked');
  }

  const user = await userRepository.findById(decoded.userId);
  if (!user || !user.isActive) throw new Error('User not found or inactive');

  const newRefreshToken = generateRefreshToken({
    userId:    user.id,
    sessionId: session.sessionId,
  });
  const newTokenHash = hashRefreshToken(newRefreshToken);

  // Rotate token hash in-place (same session, new hash). Compare-and-swap on the
  // hash we just verified: if a concurrent refresh rotated it first, this
  // request loses and must not mint a second valid token pair (NEW-01).
  const rotated = await userRepository.rotateRefreshSession(session.sessionId, session.tokenHash, {
    // NEW-03: RefreshSession has no lastUsedAt column (Prisma rejected the
    // update at runtime, so every refresh failed); updatedAt records last use.
    tokenHash:  newTokenHash,
    ...(deviceInfo ? { deviceInfo } : {}),
  });
  if (!rotated) {
    logWarn('Refresh token rotation lost a concurrent race', { userId: user.id, sessionId: session.sessionId });
    throw new Error('Invalid refresh token - already rotated');
  }

  const accessToken = generateAccessToken({
    userId:    user.id,
    email:     user.email,
    role:      user.role as any,
    sessionId: session.sessionId,
  } as IAccessTokenPayload);

  logInfo('Tokens refreshed successfully', { userId: user.id, sessionId: session.sessionId });
  return { accessToken, refreshToken: newRefreshToken };
};

// ---------------------------------------------------------------------------
// Logout
// ---------------------------------------------------------------------------
export const logoutCurrentDevice = async (sessionId: string, userId: string): Promise<void> => {
  const session = await userRepository.findRefreshSession(sessionId);
  if (!session || session.userId !== userId) throw new Error('Session not found');

  await userRepository.revokeRefreshSessionWithReason(sessionId, 'User logout');
  logInfo('User logged out from current device', { userId, sessionId });
};

export const logoutAllDevices = async (userId: string): Promise<number> => {
  await userRepository.revokeAllUserSessions(userId);
  logInfo('User logged out from all devices', { userId });
  // count is approximate — return 1 as convention
  return 1;
};

export const getUserActiveSessions = async (userId: string): Promise<RefreshSession[]> => {
  return userRepository.findActiveSessions(userId);
};

// ---------------------------------------------------------------------------
// OTP utilities
// ---------------------------------------------------------------------------
// Codes: crypto.getRandomValues (lib/otp.ts). Storage: HMAC keyed with a server
// secret. Single use is enforced atomically in the database.
const OTP_TTL_MINUTES = 5;
const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

const otpSecret = (): string => env.OTP_HASH_SECRET || env.JWT_REFRESH_SECRET;

export class OtpCooldownError extends Error {
  constructor() {
    super('Please wait before requesting a new code.');
    this.name = 'OtpCooldownError';
  }
}

const sendOtp = async (userId: string, phone: string, purpose: OtpPurpose): Promise<void> => {
  const latest = await userRepository.findLatestOtpToken(userId, purpose);
  if (latest && Date.now() - latest.createdAt.getTime() < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
    throw new OtpCooldownError();
  }

  // Invalidate previous unused OTPs for this user+purpose
  await userRepository.deleteOtpTokens(userId, purpose);

  const code      = generateNumericOtp();
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

  await userRepository.createOtpToken({
    userId,
    code:    hashOtp(code, otpSecret()),
    purpose,
    phone,
    expiresAt,
  });

  await smsService.sendOTP(phone, code);
};

const verifyOtpToken = async (
  userId: string,
  code:   string,
  purpose: OtpPurpose
): Promise<OtpToken> => {
  const token = await userRepository.findValidOtpToken({ userId, purpose });
  if (!token) throw new Error('OTP not found or expired. Request a new one.');

  // Atomic increment first, so parallel guesses all count against the limit.
  const updated = await userRepository.incrementOtpAttempts(token.id);
  if (updated.attempts > OTP_MAX_ATTEMPTS) throw new Error('Too many wrong attempts. Request a new OTP.');

  if (!otpMatches(String(code ?? ''), token.code, otpSecret())) throw new Error('Invalid OTP code.');

  // Exactly one concurrent verification of a correct code can succeed.
  const consumed = await userRepository.consumeOtpToken(token.id);
  if (!consumed) throw new Error('OTP not found or expired. Request a new one.');
  return token;
};

// ---------------------------------------------------------------------------
// Forgot / Reset password
// ---------------------------------------------------------------------------
export const forgotPassword = async (phone: string): Promise<void> => {
  const user = await userRepository.findByPhone(phone);
  if (!user || !user.isActive) return; // silently succeed — prevent enumeration

  try {
    await sendOtp(user.id, phone, OtpPurpose.password_reset);
  } catch (err) {
    // Same response as for unknown numbers, so the cooldown does not reveal accounts.
    if (err instanceof OtpCooldownError) return;
    throw err;
  }
};

export const resetPassword = async (
  phone:       string,
  otpCode:     string,
  newPassword: string
): Promise<void> => {
  const user = await userRepository.findByPhone(phone);
  if (!user || !user.isActive) throw new Error('User not found.');

  await verifyOtpToken(user.id, otpCode, OtpPurpose.password_reset);

  const hashedPassword = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS || 10);
  await userRepository.update(user.id, { password: hashedPassword });

  // Revoke all sessions for security
  await userRepository.revokeAllUserSessions(user.id);

  logInfo('Password reset successful', { userId: user.id });
};

// ---------------------------------------------------------------------------
// Phone verification
// ---------------------------------------------------------------------------
export const sendPhoneVerification = async (userId: string): Promise<void> => {
  const user = await userRepository.findById(userId);
  if (!user)       throw new Error('User not found.');
  if (!user.phone) throw new Error('No phone number on account.');
  if (user.isPhoneVerified) throw new Error('Phone already verified.');

  await sendOtp(userId, user.phone, OtpPurpose.phone_verify);
};

export const verifyPhone = async (userId: string, otpCode: string): Promise<void> => {
  await verifyOtpToken(userId, otpCode, OtpPurpose.phone_verify);
  await userRepository.update(userId, { isPhoneVerified: true });
  logInfo('Phone verified', { userId });
};

// ---------------------------------------------------------------------------
// Profile / password management
// ---------------------------------------------------------------------------
export const updateProfile = async (
  userId: string,
  data:   { firstName?: string; lastName?: string; phone?: string }
): Promise<User> => {
  const user = await userRepository.findById(userId);
  if (!user) throw new Error('User not found.');

  const updates: any = {};
  if (data.firstName) updates.firstName = data.firstName;
  if (data.lastName)  updates.lastName  = data.lastName;
  if (data.phone && data.phone !== user.phone) {
    updates.phone          = data.phone;
    updates.isPhoneVerified = false;
  }

  return userRepository.update(userId, updates);
};

export const changePassword = async (
  userId:          string,
  currentPassword: string,
  newPassword:     string
): Promise<void> => {
  const user = await userRepository.findByIdWithPassword(userId);
  if (!user) throw new Error('User not found.');

  const valid = await bcrypt.compare(currentPassword, user.password ?? '');
  if (!valid) throw new Error('Current password is incorrect.');

  const hashed = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS || 10);
  await userRepository.update(userId, { password: hashed });

  logInfo('Password changed', { userId });
};

// ---------------------------------------------------------------------------
// Email verification
// ---------------------------------------------------------------------------
const EMAIL_VERIFY_TTL_HOURS = 24;

export const sendEmailVerification = async (userId: string): Promise<void> => {
  const user = await userRepository.findById(userId);
  if (!user) throw new Error('User not found.');
  if (user.isEmailVerified) throw new Error('Email already verified.');

  await userRepository.deleteOtpTokens(userId, OtpPurpose.email_verify);

  const rawToken    = crypto.randomBytes(48).toString('hex');
  const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt   = new Date(Date.now() + EMAIL_VERIFY_TTL_HOURS * 60 * 60 * 1000);

  await userRepository.createOtpToken({
    userId,
    email:    user.email,
    code:     hashedToken,
    purpose:  OtpPurpose.email_verify,
    expiresAt,
  });

  const verifyUrl = `${env.CLIENT_URL}/verify-email?token=${rawToken}`;
  await emailService.sendEmailVerification({
    email:     user.email,
    firstName: user.firstName,
    verifyUrl,
  });

  logInfo('Email verification sent', { userId });
};

export const verifyEmailToken = async (rawToken: string): Promise<User> => {
  const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

  const token = await userRepository.findOtpByCode(hashedToken, OtpPurpose.email_verify);
  if (!token) throw new Error('Verification link is invalid or has expired.');

  // Atomic single use (two parallel clicks cannot both succeed)
  if (!(await userRepository.consumeOtpToken(token.id))) {
    throw new Error('Verification link is invalid or has expired.');
  }

  const user = await userRepository.update(token.userId, { isEmailVerified: true });
  if (!user) throw new Error('User not found.');

  logInfo('Email verified', { userId: user.id });
  return user;
};

// ---------------------------------------------------------------------------
// Cleanup (cron job helper — now delegates to repository)
// ---------------------------------------------------------------------------
export const cleanupExpiredSessions = async (): Promise<number> => {
  return userRepository.deleteExpiredSessions();
};
