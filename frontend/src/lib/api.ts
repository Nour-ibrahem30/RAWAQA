import type { ApiResponse, Cart, CartTotals, Category, CheckoutPayload, Coupon, CouponApplyResult, Order, Product, User, AdminStats } from './types';
import { getAccessToken, setAccessToken } from './auth-token';
export type { Coupon, CouponApplyResult } from './types';

export function getApiBase(): string {
  const envUrl = process.env.NEXT_PUBLIC_API_URL;
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'http://localhost:5002/api';
    }
    // Production fallback — should never reach here if NEXT_PUBLIC_API_URL is set
    return `${window.location.origin}/api`;
  }
  return 'http://localhost:5002/api';
}

/* ============ BASE FETCH ============ */
async function apiFetch<T>(
  path: string,
  options: RequestInit & { locale?: string } = {}
): Promise<ApiResponse<T>> {
  const { locale, ...fetchOptions } = options;
  const apiBase = getApiBase();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(locale ? { 'Accept-Language': locale } : {}),
    ...(fetchOptions.headers as Record<string, string> || {}),
  };

  // Attach auth token if available (client side)
  if (typeof window !== 'undefined') {
    const token = getAccessToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const sessionId = localStorage.getItem('sessionId');
    if (sessionId && !token) headers['X-Session-ID'] = sessionId;
  }

  const controller = new AbortController();
  // 30s default: the API may be on a platform with cold starts (e.g. Render free tier),
  // where the first request after idle can take well over the old 8s budget.
  const timeoutId = setTimeout(() => controller.abort(), (fetchOptions as any)?.timeout || 30000);

  let res: Response;
  try {
    res = await fetch(`${apiBase}${path}`, {
      cache: 'no-store',
      // SECURITY FIX (MED-06): Include credentials to send httpOnly cookies
      // Refresh token is now stored in httpOnly cookie, not localStorage
      credentials: 'include',
      // Spread first so our explicit signal override wins below.
      ...fetchOptions,
      // Prefer caller-provided signal (e.g. component unmount); fall back to the
      // internal 30-second AbortController. Note: must come AFTER the spread so
      // it is not overwritten by fetchOptions.signal.
      signal: fetchOptions.signal ?? controller.signal,
      headers,
    });
  } catch (e: any) {
    // Turn the cryptic "signal is aborted without reason" DOMException into a clear message.
    if (e?.name === 'AbortError' || /aborted/i.test(e?.message || '')) {
      throw new Error('The server took too long to respond. It may be waking up — please try again.');
    }
    throw e;
  } finally {
    clearTimeout(timeoutId);
  }

  // Token expired — try refresh
  if (res.status === 401 && typeof window !== 'undefined') {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      headers['Authorization'] = `Bearer ${getAccessToken()}`;
      const retry = await fetch(`${apiBase}${path}`, {
        ...fetchOptions,
        credentials: 'include',
        headers,
      });
      return retry.json();
    }
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const detailMsg = Array.isArray(err?.details)
      ? err.details.map((d: any) => `${d.field ? d.field.replace(/^body\./, '') + ': ' : ''}${d.message}`).join(' | ')
      : '';
    throw new Error(detailMsg || err?.message || `API error ${res.status}`);
  }

  return res.json();
}

/**
 * Token handling (F-18):
 *  - refresh token: httpOnly cookie only (set/rotated/cleared by the backend);
 *  - access token: memory only (lib/auth-token.ts), sent as a Bearer header.
 * Nothing credential-bearing is written to Web Storage.
 */
// F-18: the access token lives only in memory (lib/auth-token.ts). Refresh
// rotates the httpOnly refresh cookie, and the backend treats a replayed
// (already rotated) refresh token as theft and revokes the session. So:
//  - one refresh at a time per tab (single-flight promise), and
//  - one at a time across tabs (Web Locks API), so tab B sends the cookie that
//    tab A's refresh just rotated instead of the stale one.
let refreshInFlight: Promise<boolean> | null = null;

async function doRefresh(): Promise<boolean> {
  const apiBase = getApiBase();
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${apiBase}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include', // the refresh token travels only as the httpOnly cookie
      body: JSON.stringify({}),
    });
    // 409: another request rotated the token first; the browser now holds the
    // new cookie, so retry once.
    if (res.status === 409) continue;
    if (!res.ok) {
      setAccessToken(null);
      return false;
    }
    const data = await res.json();
    setAccessToken(data?.data?.accessToken ?? null);
    return !!data?.data?.accessToken;
  }
  return false;
}

export async function tryRefreshToken(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  const run = async (): Promise<boolean> => {
    try {
      const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : undefined;
      if (locks?.request) {
        return await locks.request('rawaqa-auth-refresh', () => doRefresh());
      }
      return await doRefresh();
    } catch {
      return false;
    }
  };
  refreshInFlight = run().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/* ============ AUTH ============ */
export const authApi = {
  register: (payload: { firstName: string; lastName: string; email: string; phone: string; password: string }) =>
    apiFetch<{ user: User; accessToken: string; /** no longer returned: httpOnly cookie only (F-18) */ refreshToken?: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (email: string, password: string) =>
    apiFetch<{ user: User; accessToken: string; /** no longer returned: httpOnly cookie only (F-18) */ refreshToken?: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  /** Single-use OIDC nonce; also sets the httpOnly binding cookie. */
  googleNonce: () =>
    apiFetch<{ nonce: string; binding: string; expiresAt: string }>('/auth/google/nonce', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  googleAuth: (credential: string, binding?: string) =>
    apiFetch<{ user: User; accessToken: string; /** no longer returned: httpOnly cookie only (F-18) */ refreshToken?: string }>('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential }),
      ...(binding ? { headers: { 'X-Google-Binding': binding } as HeadersInit } : {}),
    }),

  /** F-07: explicitly link Google to the signed-in account. */
  googleLink: (credential: string, binding?: string) =>
    apiFetch('/auth/google/link', {
      method: 'POST',
      body: JSON.stringify({ credential }),
      ...(binding ? { headers: { 'X-Google-Binding': binding } as HeadersInit } : {}),
    }),
  logout: () =>
    apiFetch('/auth/logout', {
      method: 'POST',
      // SECURITY FIX (MED-06): No body needed, backend reads refresh token from cookie
      body: JSON.stringify({}),
    }),

  me: (locale?: string) => apiFetch<User>('/auth/me', { locale }),

  updateProfile: (payload: { firstName?: string; lastName?: string; phone?: string }) =>
    apiFetch<User>('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  changePassword: (currentPassword: string, newPassword: string) =>
    apiFetch('/auth/change-password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  forgotPassword: (phone: string) =>
    apiFetch('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  resetPassword: (phone: string, otp: string, newPassword: string) =>
    apiFetch('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ phone, otp, newPassword }),
    }),

  sendPhoneOtp: () =>
    apiFetch('/auth/send-phone-otp', { method: 'POST' }),

  verifyPhone: (otp: string) =>
    apiFetch('/auth/verify-phone', {
      method: 'POST',
      body: JSON.stringify({ otp }),
    }),

  sendEmailVerification: () =>
    apiFetch('/auth/send-email-verification', { method: 'POST' }),

  verifyEmail: (token: string) =>
    apiFetch('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
};

/* ============ PRODUCTS ============ */
export const productsApi = {
  list: async (params: {
    page?: number;
    limit?: number;
    category?: string;
    search?: string;
    sort?: string;
    order?: string;
    minPrice?: number;
    maxPrice?: number;
    inStock?: boolean;
    _t?: number;
  } = {}, locale = 'ar') => {
    try {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => v !== undefined && q.set(k, String(v)));
      if (params.sort) {
        q.set('sortBy', params.sort);
      }
      if (params.order) {
        q.set('sortOrder', params.order);
      }
      return await apiFetch<Product[]>(`/products?${q}`, { locale });
    } catch {
      // Fallback to static data
      const { STATIC_PRODUCTS } = await import('./staticProducts');
      let data = [...STATIC_PRODUCTS];
      if (params.category) data = data.filter(p => p.category?.slug === params.category || (p.category as any) === params.category);
      if (params.search) {
        const q = params.search.toLowerCase();
        data = data.filter(p => p.nameEn.toLowerCase().includes(q) || p.nameAr.includes(q));
      }
      if (params.inStock) data = data.filter(p => (p.inventory?.availableQuantity ?? 0) > 0);
      if (params.sort === 'price' && params.order === 'asc') data.sort((a, b) => a.price - b.price);
      if (params.sort === 'price' && params.order === 'desc') data.sort((a, b) => b.price - a.price);
      if (params.sort === 'createdAt' && params.order === 'asc') data.reverse();
      const page = params.page ?? 1;
      const limit = params.limit ?? 12;
      const start = (page - 1) * limit;
      return {
        success: true,
        data: data.slice(start, start + limit),
        pagination: { page, limit, total: data.length, pages: Math.ceil(data.length / limit) },
      };
    }
  },

  get: async (id: string, locale = 'ar') => {
    try {
      return await apiFetch<Product>(`/products/${id}`, { locale });
    } catch {
      const { STATIC_PRODUCTS } = await import('./staticProducts');
      const p = STATIC_PRODUCTS.find(x => x.id === id || x.sku === id);
      if (!p) throw new Error('Product not found');
      return { success: true, data: p };
    }
  },

  featured: async (locale = 'ar') => {
    try {
      const res = await apiFetch<Product[]>('/products/featured?limit=6', { locale });
      if (res.data && res.data.length > 0) return res;
      throw new Error('empty');
    } catch {
      const { STATIC_PRODUCTS } = await import('./staticProducts');
      return { success: true, data: STATIC_PRODUCTS.filter(p => p.featured) };
    }
  },

  related: async (id: string, locale = 'ar') => {
    try {
      return await apiFetch<Product[]>(`/products/${id}/related?limit=4`, { locale });
    } catch {
      const { STATIC_PRODUCTS } = await import('./staticProducts');
      const p = STATIC_PRODUCTS.find(x => x.id === id);
      const others = STATIC_PRODUCTS.filter(x => x.id !== id && x.category.slug === p?.category.slug).slice(0, 4);
      return { success: true, data: others };
    }
  },

  // Admin
  create: (payload: Partial<Product>) =>
    apiFetch<Product>('/products', { method: 'POST', body: JSON.stringify(payload) }),

  update: (id: string, payload: Partial<Product>) =>
    apiFetch<Product>(`/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),

  delete: (id: string) =>
    apiFetch(`/products/${id}`, { method: 'DELETE' }),

  lowStock: () => apiFetch<Product[]>('/products/low-stock'),
};

/* ============ CATEGORIES ============ */
export const categoriesApi = {
  list: async (locale = 'ar') => {
    try {
      return await apiFetch<Category[]>('/categories/active', { locale });
    } catch {
      const { STATIC_CATEGORIES } = await import('./staticProducts');
      return { success: true, data: STATIC_CATEGORIES as Category[] };
    }
  },
  all: async (locale = 'ar') => {
    try {
      return await apiFetch<Category[]>('/categories', { locale });
    } catch {
      const { STATIC_CATEGORIES } = await import('./staticProducts');
      return { success: true, data: STATIC_CATEGORIES as Category[] };
    }
  },
  get: (id: string, locale = 'ar') => apiFetch<Category>(`/categories/${id}`, { locale }),
  create: (payload: Partial<Category>) =>
    apiFetch<Category>('/categories', { method: 'POST', body: JSON.stringify(payload) }),
  update: (id: string, payload: Partial<Category>) =>
    apiFetch<Category>(`/categories/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  delete: (id: string) => apiFetch(`/categories/${id}`, { method: 'DELETE' }),
};

/* ============ CART ============ */
export const cartApi = {
  get: (locale = 'ar') => apiFetch<Cart>('/cart', { locale }),
  add: (productId: string, quantity: number) =>
    apiFetch<Cart>('/cart/items', {
      method: 'POST',
      body: JSON.stringify({ productId, quantity }),
    }),
  update: (productId: string, quantity: number) =>
    apiFetch<Cart>(`/cart/items/${productId}`, {
      method: 'PUT',
      body: JSON.stringify({ quantity }),
    }),
  remove: (productId: string) =>
    apiFetch<Cart>(`/cart/items/${productId}`, { method: 'DELETE' }),
  clear: () => apiFetch('/cart', { method: 'DELETE' }),
  totals: (governorate?: string) =>
    apiFetch<CartTotals>(`/cart/totals${governorate ? `?governorate=${governorate}` : ''}`),
  merge: (guestSessionId: string) =>
    apiFetch('/cart/merge', { method: 'POST', body: JSON.stringify({ guestSessionId }) }),
};

/* ============ CHECKOUT ============ */
export const checkoutApi = {
  create: (payload: CheckoutPayload, idempotencyKey: string) =>
    apiFetch<Order & { requiresPaymentRedirect?: boolean }>('/checkout', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'Idempotency-Key': idempotencyKey } as HeadersInit,
    }),
  cancel: (orderId: string, reason: string) =>
    apiFetch(`/checkout/cancel/${orderId}`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
};

/* ============ PAYMENTS ============ */
export interface PaymentSessionResponse {
  paymentId: string;
  paymentUrl: string;
  kashierOrderId: string;
}

export const paymentsApi = {
  createSession: (orderId: string) =>
    apiFetch<PaymentSessionResponse>('/payments/create-session', {
      method: 'POST',
      body: JSON.stringify({ orderId }),
    }),
  
  get: (paymentId: string) =>
    apiFetch<any>(`/payments/${paymentId}`),
  
  getByOrder: (orderId: string) =>
    apiFetch<any[]>(`/payments/order/${orderId}`),
};

/* ============ COUPONS ============ */
// Normalize coupon response to ensure _id is always present
const normalizeCoupon = (coupon: any): Coupon => ({
  ...coupon,
  _id: coupon._id || coupon.id,
});

const normalizeCoupons = (coupons: any[]): Coupon[] => coupons.map(normalizeCoupon);

export const couponsApi = {
  apply: (code: string, cartTotal: number, productIds?: string[]) =>
    apiFetch<CouponApplyResult>('/coupons/apply', {
      method: 'POST',
      body: JSON.stringify({ code, cartTotal, productIds }),
    }),

  list: (page = 1, isActive?: boolean) => {
    const q = new URLSearchParams({ page: String(page), limit: '50' });
    if (isActive !== undefined) q.set('isActive', String(isActive));
    return apiFetch<Coupon[]>(`/coupons?${q}`).then(r => ({ ...r, data: normalizeCoupons(r.data) }));
  },

  getByCode: (code: string) => apiFetch<Coupon>(`/coupons/${code}`).then(r => ({ ...r, data: normalizeCoupon(r.data) })),

  create: (data: Partial<Coupon>) =>
    apiFetch<Coupon>('/coupons', {
      method: 'POST',
      body: JSON.stringify(data),
    }).then(r => ({ ...r, data: normalizeCoupon(r.data) })),

  update: (id: string, data: Partial<Coupon>) =>
    apiFetch<Coupon>(`/coupons/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }).then(r => ({ ...r, data: normalizeCoupon(r.data) })),

  toggle: (id: string, isActive: boolean) =>
    apiFetch<Coupon>(`/coupons/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ isActive }),
    }).then(r => ({ ...r, data: normalizeCoupon(r.data) })),

  delete: (id: string) =>
    apiFetch(`/coupons/${id}`, {
      method: 'DELETE',
    }),
};

/* ============ ORDERS ============ */
export const ordersApi = {
  myOrders: (page = 1, locale = 'ar') =>
    apiFetch<Order[]>(`/orders/my?page=${page}&limit=10`, { locale }),

  get: (id: string, locale = 'ar') =>
    apiFetch<Order>(`/orders/${id}`, { locale }),

  /**
   * Get order by order number for tracking
   * SECURITY FIX (HIGH-03): Public tracking now requires phone verification
   * @param orderNumber - The order number (e.g., "ORD-XXXXX")
   * @param locale - Language locale
   * @param phone - Required for unauthenticated tracking (matches shippingPhone)
   */
  getByNumber: (orderNumber: string, locale = 'ar', phone?: string) => {
    const params = new URLSearchParams();
    if (phone) params.set('phone', phone);
    const queryStr = params.toString();
    return apiFetch<Order>(`/orders/number/${orderNumber}${queryStr ? `?${queryStr}` : ''}`, { locale });
  },

  stats: () => apiFetch<{ totalOrders: number; totalRevenue: number }>('/orders/stats'),

  // Admin
  adminList: (page = 1, status?: string) => {
    const q = new URLSearchParams({ page: String(page), limit: '20' });
    if (status) q.set('status', status);
    return apiFetch<Order[]>(`/orders?${q}`);
  },

  updateStatus: (id: string, status: string, note?: string) =>
    apiFetch<Order>(`/orders/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status, note }),
    }),
};

/* ============ ADMIN ============ */
export const adminApi = {
  stats: () => apiFetch<AdminStats>('/orders/stats'),
  dashboardStats: () => apiFetch<any>('/admin/stats'),
  customers: (page = 1) => apiFetch<{ users: User[]; pagination: unknown }>(`/admin/customers?page=${page}`),
  getSettings: () => apiFetch<Record<string, string>>('/settings'),
  updateSettings: (colors: Record<string, string>) =>
    apiFetch<Record<string, string>>('/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({ colors }),
    }),

  // Excel export — returns a blob URL for direct download
  exportOrders: async (params?: { status?: string; from?: string; to?: string }) => {
    const token = typeof window !== 'undefined' ? getAccessToken() : '';
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.from)   q.set('from', params.from);
    if (params?.to)     q.set('to', params.to);
    const url = `${getApiBase()}/admin/export/orders${q.toString() ? '?' + q : ''}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Export failed');
    const blob = await res.blob();
    return blob;
  },

  exportAnalytics: async () => {
    const token = typeof window !== 'undefined' ? getAccessToken() : '';
    const res = await fetch(`${getApiBase()}/admin/export/analytics`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Export failed');
    return res.blob();
  },
};

/* ============ WISHLIST ============ */
export const wishlistApi = {
  get: () => apiFetch<{ products: Product[] }>('/wishlist'),
  add: (productId: string) => apiFetch(`/wishlist/${productId}`, { method: 'POST' }),
  remove: (productId: string) => apiFetch(`/wishlist/${productId}`, { method: 'DELETE' }),
  toggle: (productId: string) =>
    apiFetch<{ inWishlist: boolean }>(`/wishlist/${productId}/toggle`, { method: 'POST' }),
  check: (productId: string) =>
    apiFetch<{ inWishlist: boolean }>(`/wishlist/${productId}/check`),
  clear: () => apiFetch('/wishlist', { method: 'DELETE' }),
};

/* ============ REVIEWS ============ */
export interface Review {
  id: string;
  _id?: string;
  user: { id: string; name: string; email?: string };
  product?: any;
  rating: number;
  titleAr?: string;
  titleEn?: string;
  comment: string;
  isApproved?: boolean;
  isVerifiedPurchase: boolean;
  helpfulVotes: number;
  createdAt: string;
}

// Normalize review response to ensure both id and _id are present
const normalizeReview = (review: any): Review => ({
  ...review,
  id: review.id || review._id,
  _id: review._id || review.id,
});

const normalizeReviews = (reviews: any[]): Review[] => reviews.map(normalizeReview);

export const reviewsApi = {
  recent: (limit = 6) => apiFetch<Review[]>(`/reviews/recent?limit=${limit}`).then(r => ({ ...r, data: normalizeReviews(r.data) })),
  list: (productId: string, page = 1, locale = 'ar') =>
    apiFetch<Review[]>(`/products/${productId}/reviews?page=${page}&limit=10`, { locale }).then(r => ({ ...r, data: normalizeReviews(r.data) })),
  add: (productId: string, payload: { rating: number; comment: string; titleAr?: string; titleEn?: string }) =>
    apiFetch<Review>(`/products/${productId}/reviews`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then(r => ({ ...r, data: normalizeReview(r.data) })),
  markHelpful: (reviewId: string) =>
    apiFetch(`/reviews/${reviewId}/helpful`, { method: 'POST' }),
  remove: (reviewId: string) =>
    apiFetch(`/reviews/${reviewId}`, { method: 'DELETE' }),
  adminAll: (status = 'all', page = 1) =>
    apiFetch<any[]>(`/admin/reviews?status=${status}&page=${page}&limit=20`).then(r => ({ ...r, data: normalizeReviews(r.data) })),
  adminPending: (page = 1) =>
    apiFetch<any[]>(`/admin/reviews/pending?page=${page}&limit=20`).then(r => ({ ...r, data: normalizeReviews(r.data) })),
  adminApprove: (id: string, approve = true) =>
    apiFetch(`/reviews/${id}/approve`, { method: 'PUT', body: JSON.stringify({ approve }) }),
  adminDelete: (id: string) =>
    apiFetch(`/reviews/${id}`, { method: 'DELETE' }),
};

/* ============ SITE CONTENT ============ */
export const contentApi = {
  getAll: () => apiFetch<Record<string, any>>('/content'),
  get: (section: string) => apiFetch<Record<string, any>>(`/content/${section}`),
  adminGetAll: () => apiFetch<{ data: Record<string, any>; sections: string[] }>('/admin/content'),
  update: (section: string, data: Record<string, any>) =>
    apiFetch<Record<string, any>>(`/admin/content/${section}`, {
      method: 'PUT',
      body: JSON.stringify({ data }),
    }),
};

/* ============ ADS ============ */
export interface Ad {
  _id: string;
  id?: string;
  titleAr: string;
  titleEn: string;
  subtitleAr?: string;
  subtitleEn?: string;
  imageUrl: string;
  publicId?: string;
  linkUrl?: string;
  placement: 'homepage_banner' | 'homepage_mid' | 'shop_sidebar' | 'product_page';
  isActive: boolean;
  order: number;
  startDate?: string;
  endDate?: string;
  createdAt: string;
}

// Normalize ad response to ensure _id is always present
const normalizeAd = (ad: any): Ad => ({
  ...ad,
  _id: ad._id || ad.id,
});

const normalizeAds = (ads: any[]): Ad[] => ads.map(normalizeAd);

export const adsApi = {
  // Public
  list: (placement?: string) =>
    apiFetch<Ad[]>(`/ads${placement ? `?placement=${placement}` : ''}`).then(r => ({ ...r, data: normalizeAds(r.data) })),

  // Admin
  adminList: () => apiFetch<Ad[]>('/admin/ads').then(r => ({ ...r, data: normalizeAds(r.data) })),
  create: (payload: Partial<Ad>) =>
    apiFetch<Ad>('/admin/ads', { method: 'POST', body: JSON.stringify(payload) }).then(r => ({ ...r, data: normalizeAd(r.data) })),
  update: (id: string, payload: Partial<Ad>) =>
    apiFetch<Ad>(`/admin/ads/${id}`, { method: 'PUT', body: JSON.stringify(payload) }).then(r => ({ ...r, data: normalizeAd(r.data) })),
  toggle: (id: string) =>
    apiFetch<{ id: string; isActive: boolean }>(`/admin/ads/${id}/toggle`, { method: 'PATCH' }),
  delete: (id: string) =>
    apiFetch(`/admin/ads/${id}`, { method: 'DELETE' }),
};

/* ============ UPLOAD ============ */
export const uploadApi = {
  direct: async (files: File[]): Promise<string[]> => {
    const formData = new FormData();
    files.forEach((f) => formData.append('images', f));
    const apiBase = getApiBase();
    let token = typeof window !== 'undefined' ? getAccessToken() : null;

    let res = await fetch(`${apiBase}/upload/direct`, {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
    });

    // If unauthorized, attempt token refresh and retry
    if (res.status === 401 && typeof window !== 'undefined') {
      const refreshed = await tryRefreshToken();
      if (refreshed) {
        token = getAccessToken();
        res = await fetch(`${apiBase}/upload/direct`, {
          method: 'POST',
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: formData,
        });
      }
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Image upload failed');
    }
    const data = await res.json();
    return data.urls || (data.data ? data.data.map((d: any) => d.url) : []);
  },
};

export interface ShippingAddressPayload {
  _id?: string;
  id?: string;
  firstName: string;
  lastName: string;
  phone: string;
  email?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  governorate: string;
  postalCode?: string;
  isDefault?: boolean;
}

// Normalize address response to ensure _id is always present
const normalizeAddress = (addr: any): ShippingAddressPayload => ({
  ...addr,
  _id: addr._id || addr.id,
});

const normalizeAddresses = (addrs: any[]): ShippingAddressPayload[] => addrs.map(normalizeAddress);

export const addressesApi = {
  list: () => apiFetch<ShippingAddressPayload[]>('/addresses').then(r => ({ ...r, data: normalizeAddresses(r.data) })),
  create: (payload: ShippingAddressPayload) =>
    apiFetch<ShippingAddressPayload>('/addresses', { method: 'POST', body: JSON.stringify(payload) }).then(r => ({ ...r, data: normalizeAddress(r.data) })),
  update: (id: string, payload: Partial<ShippingAddressPayload>) =>
    apiFetch<ShippingAddressPayload>(`/addresses/${id}`, { method: 'PUT', body: JSON.stringify(payload) }).then(r => ({ ...r, data: normalizeAddress(r.data) })),
  remove: (id: string) => apiFetch(`/addresses/${id}`, { method: 'DELETE' }),
};
