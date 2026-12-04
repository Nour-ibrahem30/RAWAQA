import { Request, Response } from 'express';
import {
  registerUser,
  loginUser,
  googleAuth,
  linkGoogleAccount,
  GoogleLinkRequiredError,
  refreshTokens,
  logoutCurrentDevice,
  logoutAllDevices,
  getUserActiveSessions,
  IDeviceInfo,
} from '../services/auth.service';
import { logError } from '../config/logger';
import { env } from '../config/env';
import { getAccessTokenExpiryMs, getRefreshTokenExpiryMs } from '../utils/jwt';
import {
  createGoogleChallenge,
  GOOGLE_BINDING_COOKIE,
  GOOGLE_CHALLENGE_TTL_MS,
} from '../services/auth-challenge.service';

// Cookie flags shared by auth cookies (same policy as the token cookies).
const baseCookieOptions = () => {
  const isProd = env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProd ? true : env.COOKIE_SECURE,
    sameSite: (isProd ? 'none' : env.COOKIE_SAME_SITE) as 'strict' | 'lax' | 'none',
    path: '/',
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };
};

// Extract device info from request
const getDeviceInfo = (req: Request): IDeviceInfo => {
  return {
    userAgent: req.headers['user-agent'],
    ip: (req.ip || req.socket.remoteAddress) as string,
    platform: req.headers['sec-ch-ua-platform'] as string,
    browser: req.headers['sec-ch-ua'] as string,
  };
};

// Set token cookies
const setTokenCookies = (
  res: Response,
  accessToken: string,
  refreshToken: string
): void => {
  const isProd = env.NODE_ENV === 'production';
  const cookieOptions = {
    httpOnly: true,
    secure: isProd ? true : env.COOKIE_SECURE,
    sameSite: (isProd ? 'none' : env.COOKIE_SAME_SITE) as 'strict' | 'lax' | 'none',
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };

  // Cookie lifetimes equal the token lifetimes (F-19): a cookie must never
  // outlive the credential it carries.
  res.cookie('accessToken', accessToken, {
    ...cookieOptions,
    path: '/',
    maxAge: getAccessTokenExpiryMs(),
  });

  res.cookie('refreshToken', refreshToken, {
    ...cookieOptions,
    path: '/',
    maxAge: getRefreshTokenExpiryMs(),
  });
};

// Clear token cookies
const clearTokenCookies = (res: Response): void => {
  const isProd = env.NODE_ENV === 'production';
  const cookieOptions = {
    httpOnly: true,
    secure: isProd ? true : env.COOKIE_SECURE,
    sameSite: (isProd ? 'none' : env.COOKIE_SAME_SITE) as 'strict' | 'lax' | 'none',
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };

  res.clearCookie('accessToken', { ...cookieOptions, path: '/' });
  res.clearCookie('refreshToken', { ...cookieOptions, path: '/' });
};

/**
 * POST /api/auth/register
 * Register new user
 */
export const register = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password, firstName, lastName, phone } = req.body;

    const user = await registerUser({
      email,
      password,
      firstName,
      lastName,
      phone,
    });

    res.status(201).json({
      success: true,
      message: 'User registered successfully. Please check your email to verify your account.',
      data: {
        user: {
          id:              user.id,
          email:           user.email,
          firstName:       user.firstName,
          lastName:        user.lastName,
          role:            user.role,
          isEmailVerified: user.isEmailVerified,
        },
      },
    });

    // Send verification email in the background (non-blocking)
    sendEmailVerification(user.id).catch((err) => {
      logError('Failed to send registration verification email', err);
    });
  } catch (error) {
    logError('Registration error', error);

    if (error instanceof Error && error.message.includes('already exists')) {
      res.status(409).json({
        success: false,
        error: 'Conflict',
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to register user',
    });
  }
};

/**
 * POST /api/auth/login
 * Login user
 */
export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;
    const deviceInfo = getDeviceInfo(req);

    const result = await loginUser(email, password, deviceInfo);

    // Set cookies
    setTokenCookies(res, result.accessToken, result.refreshToken);

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        user: result.user,
        accessToken: result.accessToken,
        // refreshToken is delivered only as an httpOnly cookie (F-18)
      },
    });
  } catch (error) {
    logError('Login error', error);

    if (
      error instanceof Error &&
      (error.message.includes('Invalid') || error.message.includes('deactivated'))
    ) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to login',
    });
  }
};

/**
 * POST /api/auth/google/nonce
 * Issue a single-use OIDC nonce for Google sign-in and bind it to this browser
 * with an httpOnly cookie. The nonce is passed to Google Identity Services and
 * comes back inside the signed ID token.
 */
export const googleNonce = async (_req: Request, res: Response): Promise<void> => {
  try {
    const challenge = await createGoogleChallenge();
    res.cookie(GOOGLE_BINDING_COOKIE, challenge.bindingSecret, {
      ...baseCookieOptions(),
      maxAge: GOOGLE_CHALLENGE_TTL_MS,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      success: true,
      // The binding secret is also returned so the page can send it back in the
      // X-Google-Binding header when the browser blocks the cross-site cookie (Safari ITP).
      data: { nonce: challenge.nonce, binding: challenge.bindingSecret, expiresAt: challenge.expiresAt.toISOString() },
    });
  } catch (error) {
    logError('Google nonce issue error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to start Google sign-in',
    });
  }
};

/**
 * POST /api/auth/google
 * Authenticate with a Google ID token (credential). Requires the binding cookie
 * set by POST /api/auth/google/nonce unless GOOGLE_NONCE_REQUIRED=false.
 */
export const googleLogin = async (req: Request, res: Response): Promise<void> => {
  const headerBinding = req.headers['x-google-binding'];
  const bindingSecret: string | undefined =
    req.cookies?.[GOOGLE_BINDING_COOKIE] || (typeof headerBinding === 'string' ? headerBinding : undefined);
  // The challenge is single use: always clear the binding cookie after an attempt.
  res.clearCookie(GOOGLE_BINDING_COOKIE, baseCookieOptions());

  try {
    const { credential } = req.body ?? {};

    if (!credential || typeof credential !== 'string') {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Google credential token is required',
      });
      return;
    }

    const deviceInfo = getDeviceInfo(req);
    const result = await googleAuth(credential, deviceInfo, { bindingSecret });

    // Set cookies only after the user and session were created successfully
    setTokenCookies(res, result.accessToken, result.refreshToken);

    res.status(200).json({
      success: true,
      message: 'Google login successful',
      data: {
        user: result.user,
        accessToken: result.accessToken,
        // refreshToken is delivered only as an httpOnly cookie (F-18)
      },
    });
  } catch (error) {
    logError('Google login error', error);

    if (error instanceof GoogleLinkRequiredError) {
      res.status(409).json({
        success: false,
        error: 'Conflict',
        code: error.code,
        message: error.message,
      });
      return;
    }

    if (
      error instanceof Error &&
      (error.message.includes('Invalid') ||
        error.message.includes('expired') ||
        error.message.includes('deactivated') ||
        error.message.includes('not configured'))
    ) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to authenticate with Google',
    });
  }
};

/**
 * POST /api/auth/google/link
 * Explicitly link a Google identity to the signed-in account (F-07). Requires an
 * authenticated session AND a fresh nonce-bound Google ID token.
 */
export const googleLink = async (req: Request, res: Response): Promise<void> => {
  const headerBinding = req.headers['x-google-binding'];
  const bindingSecret: string | undefined =
    req.cookies?.[GOOGLE_BINDING_COOKIE] || (typeof headerBinding === 'string' ? headerBinding : undefined);
  res.clearCookie(GOOGLE_BINDING_COOKIE, baseCookieOptions());
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'Unauthorized', message: 'Authentication required' });
      return;
    }
    const { credential } = req.body ?? {};
    if (!credential || typeof credential !== 'string') {
      res.status(400).json({ success: false, error: 'Bad Request', message: 'Google credential token is required' });
      return;
    }
    await linkGoogleAccount(req.user.userId, credential, { bindingSecret });
    res.status(200).json({ success: true, message: 'Google account linked' });
  } catch (error) {
    logError('Google link error', error);
    const message = error instanceof Error ? error.message : '';
    if (message.includes('conflict')) {
      res.status(409).json({ success: false, error: 'Conflict', message });
      return;
    }
    if (message.includes('Invalid') || message.includes('not configured')) {
      res.status(401).json({ success: false, error: 'Unauthorized', message });
      return;
    }
    res.status(500).json({ success: false, error: 'Internal Server Error', message: 'Failed to link Google account' });
  }
};
/**
 * POST /api/auth/refresh
 * Refresh access token
 */
export const refresh = async (req: Request, res: Response): Promise<void> => {
  try {
    // Get refresh token from body or cookie
    const refreshToken = req.body.refreshToken || req.cookies.refreshToken;

    if (!refreshToken) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: 'Refresh token is required',
      });
      return;
    }

    const deviceInfo = getDeviceInfo(req);
    const tokens = await refreshTokens(refreshToken, deviceInfo);

    // Set new cookies
    setTokenCookies(res, tokens.accessToken, tokens.refreshToken);

    res.status(200).json({
      success: true,
      message: 'Token refreshed successfully',
      data: {
        accessToken: tokens.accessToken,
        // refreshToken is delivered only as an httpOnly cookie (F-18)
      },
    });
  } catch (error) {
    logError('Refresh token error', error);

    // Lost a concurrent rotation race: the winning request already set fresh
    // cookies, so do NOT clear them here (that would log the user out).
    if (error instanceof Error && error.message.includes('already rotated')) {
      res.status(409).json({
        success: false,
        error: 'Conflict',
        message: 'Token was refreshed by a concurrent request; retry with the current cookie',
      });
      return;
    }

    if (
      error instanceof Error &&
      (error.message.includes('Invalid') ||
        error.message.includes('expired') ||
        error.message.includes('revoked'))
    ) {
      // Clear cookies on invalid refresh token
      clearTokenCookies(res);

      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to refresh token',
    });
  }
};

/**
 * POST /api/auth/logout
 * Logout current device
 */
export const logout = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: 'Authentication required',
      });
      return;
    }

    await logoutCurrentDevice(req.user.sessionId, req.user.userId);

    // Clear cookies
    clearTokenCookies(res);

    res.status(200).json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    logError('Logout error', error);

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to logout',
    });
  }
};

/**
 * POST /api/auth/logout-all
 * Logout from all devices
 */
export const logoutAll = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: 'Authentication required',
      });
      return;
    }

    const count = await logoutAllDevices(req.user.userId);

    // Clear cookies
    clearTokenCookies(res);

    res.status(200).json({
      success: true,
      message: 'Logged out from all devices successfully',
      data: {
        sessionsRevoked: count,
      },
    });
  } catch (error) {
    logError('Logout all error', error);

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to logout from all devices',
    });
  }
};

/**
 * GET /api/auth/sessions
 * Get user active sessions
 */
export const getSessions = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: 'Authentication required',
      });
      return;
    }

    const sessions = await getUserActiveSessions(req.user.userId);

    res.status(200).json({
      success: true,
      data: {
        sessions: sessions.map((session) => ({
          sessionId: session.sessionId,
          deviceInfo: session.deviceInfo,
          issuedAt: session.createdAt,   // Prisma schema uses createdAt instead of issuedAt
          lastUsedAt: (session as any).lastUsedAt ?? session.updatedAt,
          expiresAt: session.expiresAt,
          isCurrent: session.sessionId === req.user?.sessionId,
        })),
      },
    });
  } catch (error) {
    logError('Get sessions error', error);

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to get sessions',
    });
  }
};

/**
 * GET /api/auth/me
 * Get current user
 */
export const getCurrentUser = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: 'Authentication required',
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        user: {
          id: req.user.userId,
          email: req.user.email,
          role: req.user.role,
        },
      },
    });
  } catch (error) {
    logError('Get current user error', error);

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to get current user',
    });
  }
};

import {
  forgotPassword,
  resetPassword,
  sendPhoneVerification,
  verifyPhone,
  updateProfile,
  changePassword,
  sendEmailVerification,
  verifyEmailToken,
} from '../services/auth.service';

// POST /api/auth/forgot-password
export const forgotPasswordHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { phone } = req.body;
    if (!phone) { res.status(400).json({ success: false, message: 'Phone number is required' }); return; }
    await forgotPassword(phone);
    // Always return success to prevent phone enumeration
    res.json({ success: true, message: 'If this phone is registered, an OTP has been sent' });
  } catch (err) {
    logError('forgotPassword error', err);
    res.status(500).json({ success: false, message: 'Failed to process request' });
  }
};

// POST /api/auth/reset-password
export const resetPasswordHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { phone, otp, newPassword } = req.body;
    if (!phone || !otp || !newPassword) {
      res.status(400).json({ success: false, message: 'phone, otp, and newPassword are required' });
      return;
    }
    await resetPassword(phone, otp, newPassword);
    res.json({ success: true, message: 'Password reset successfully. Please log in.' });
  } catch (err) {
    logError('resetPassword error', err);
    const msg = err instanceof Error ? err.message : 'Failed to reset password';
    res.status(400).json({ success: false, message: msg });
  }
};

// POST /api/auth/send-phone-otp
export const sendPhoneOtpHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    await sendPhoneVerification(req.user!.userId);
    res.json({ success: true, message: 'OTP sent to your phone number' });
  } catch (err) {
    logError('sendPhoneOtp error', err);
    const msg = err instanceof Error ? err.message : 'Failed to send OTP';
    res.status(400).json({ success: false, message: msg });
  }
};

// POST /api/auth/verify-phone
export const verifyPhoneHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { otp } = req.body;
    if (!otp) { res.status(400).json({ success: false, message: 'OTP is required' }); return; }
    await verifyPhone(req.user!.userId, otp);
    res.json({ success: true, message: 'Phone verified successfully' });
  } catch (err) {
    logError('verifyPhone error', err);
    const msg = err instanceof Error ? err.message : 'Verification failed';
    res.status(400).json({ success: false, message: msg });
  }
};

// PUT /api/auth/profile
export const updateProfileHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { firstName, lastName, phone } = req.body;
    const user = await updateProfile(req.user!.userId, { firstName, lastName, phone });
    res.json({ success: true, message: 'Profile updated', data: user });
  } catch (err) {
    logError('updateProfile error', err);
    res.status(500).json({ success: false, message: 'Failed to update profile' });
  }
};

// PUT /api/auth/change-password
export const changePasswordHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      res.status(400).json({ success: false, message: 'currentPassword and newPassword are required' });
      return;
    }
    await changePassword(req.user!.userId, currentPassword, newPassword);
    res.json({ success: true, message: 'Password changed successfully' });
  } catch (err) {
    logError('changePassword error', err);
    const msg = err instanceof Error ? err.message : 'Failed to change password';
    res.status(400).json({ success: false, message: msg });
  }
};

// POST /api/auth/send-email-verification
export const sendEmailVerificationHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    await sendEmailVerification(req.user!.userId);
    res.json({ success: true, message: 'Verification email sent' });
  } catch (err) {
    logError('sendEmailVerification error', err);
    const msg = err instanceof Error ? err.message : 'Failed to send verification email';
    res.status(400).json({ success: false, message: msg });
  }
};

// POST /api/auth/verify-email
export const verifyEmailHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { token } = req.body;
    if (!token) {
      res.status(400).json({ success: false, message: 'token is required' });
      return;
    }
    const user = await verifyEmailToken(token);
    res.json({
      success: true,
      message: 'Email verified successfully',
      data: { id: user.id, email: user.email, isEmailVerified: user.isEmailVerified },
    });
  } catch (err) {
    logError('verifyEmail error', err);
    const msg = err instanceof Error ? err.message : 'Verification failed';
    res.status(400).json({ success: false, message: msg });
  }
};
