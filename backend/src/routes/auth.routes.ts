import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  register,
  login,
  googleLogin,
  googleLink,
  googleNonce,
  refresh,
  logout,
  logoutAll,
  getSessions,
  getCurrentUser,
  forgotPasswordHandler,
  resetPasswordHandler,
  sendPhoneOtpHandler,
  verifyPhoneHandler,
  updateProfileHandler,
  changePasswordHandler,
  sendEmailVerificationHandler,
  verifyEmailHandler,
} from '../controllers/auth.controller';
import { authenticate } from '../middleware/auth.middleware';
import {
  validate,
  registerSchema,
  loginSchema,
  refreshTokenSchema,
} from '../middleware/validation';
import { env } from '../config/env';
import { getRuntimeRateLimitStore, getWorkerRateLimitKeyGenerator } from '../lib/worker-runtime';

const router = Router();

// Rate limiter for auth endpoints (stricter)
// `store` is undefined on Node/Render (default MemoryStore, unchanged behavior);
// on Cloudflare Workers it is a timer-free store so this limiter can be built at
// module scope without the forbidden global-scope setInterval. Window/max/message
// /headers are identical in both runtimes. See src/lib/worker-runtime.ts.
const authLimiter = rateLimit({
  windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
  max: env.AUTH_RATE_LIMIT_MAX_REQUESTS,
  message: 'Too many authentication attempts, please try again later',
  standardHeaders: true,
  legacyHeaders: false,
  store: getRuntimeRateLimitStore(),
  // Same Worker-only keyGenerator as the global limiter — reads CF-Connecting-IP
  // to avoid ERR_ERL_UNDEFINED_IP_ADDRESS on Workers where req.ip is undefined.
  // Node/Render returns undefined here → default unchanged.
  ...(getWorkerRateLimitKeyGenerator() ? { keyGenerator: getWorkerRateLimitKeyGenerator()! } : {}),
});

/**
 * @route   POST /api/auth/register
 * @desc    Register new user
 * @access  Public
 */
router.post('/register', authLimiter, validate(registerSchema), register);

/**
 * @route   POST /api/auth/login
 * @desc    Login user
 * @access  Public
 */
router.post('/login', authLimiter, validate(loginSchema), login);

/**
 * @route   POST /api/auth/google
 * @desc    Login/register with Google ID token
 * @access  Public
 */
router.post('/google/nonce', authLimiter, googleNonce);
router.post('/google', authLimiter, googleLogin);
// Explicit account linking (F-07): authenticated user + fresh nonce-bound Google ID token.
router.post('/google/link', authLimiter, authenticate, googleLink);

/**
 * @route   POST /api/auth/refresh
 * @desc    Refresh access token
 * @access  Public (requires refresh token)
 */
router.post('/refresh', authLimiter, validate(refreshTokenSchema), refresh);

/**
 * @route   POST /api/auth/logout
 * @desc    Logout current device
 * @access  Private
 */
router.post('/logout', authenticate, logout);

/**
 * @route   POST /api/auth/logout-all
 * @desc    Logout from all devices
 * @access  Private
 */
router.post('/logout-all', authenticate, logoutAll);

/**
 * @route   GET /api/auth/sessions
 * @desc    Get user active sessions
 * @access  Private
 */
router.get('/sessions', authenticate, getSessions);

/**
 * @route   GET /api/auth/me
 * @desc    Get current user info
 * @access  Private
 */
router.get('/me', authenticate, getCurrentUser);

// ─── Password Reset (public) ─────────────────────────────────────────────────
router.post('/forgot-password',  authLimiter, forgotPasswordHandler);
router.post('/reset-password',   authLimiter, resetPasswordHandler);

// ─── Phone Verification (authenticated) ──────────────────────────────────────
router.post('/send-phone-otp',   authLimiter, authenticate, sendPhoneOtpHandler);
router.post('/verify-phone',     authLimiter, authenticate, verifyPhoneHandler);

// ─── Profile & Password (authenticated) ──────────────────────────────────────
router.put('/profile',           authenticate, updateProfileHandler);
router.put('/change-password',   authLimiter, authenticate, changePasswordHandler);

// ─── Email Verification ───────────────────────────────────────────────────────
router.post('/send-email-verification', authLimiter, authenticate, sendEmailVerificationHandler);
router.post('/verify-email',     authLimiter, verifyEmailHandler);  // public — token from email link

export default router;
