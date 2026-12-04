import { Request, Response } from 'express';
import {
  getOrders,
  getOrderById,
  getOrderByNumber,
  getUserOrders,
  updateOrderStatus,
  updatePaymentStatus,
  addTrackingInfo,
  getOrderStats,
} from '../services/order.service';
import { logError } from '../config/logger';
import { OrderStatus, PaymentStatus } from '../services/order.service';

// Get all orders (admin)
// Resource-safety: admin endpoint, but still apply reasonable bounds to prevent
// accidental oversized requests. Admins can use the export endpoint for bulk data.
export const listOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawPage = parseInt(req.query.page as string) || 1;
    const rawLimit = parseInt(req.query.limit as string) || 20;
    const page = Math.min(Math.max(1, rawPage), 10000);
    const limit = Math.min(Math.max(1, rawLimit), 100);
    const status = req.query.status as OrderStatus;
    const paymentStatus = req.query.paymentStatus as PaymentStatus;

    const { orders, total } = await getOrders(
      { status, paymentStatus },
      { page, limit }
    );

    res.status(200).json({
      success: true,
      data: orders,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    logError('List orders error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to fetch orders',
    });
  }
};

// Get single order
export const getOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    
    if (!id) {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Order ID is required',
      });
      return;
    }
    
    const order = await getOrderById(id);

    if (!order) {
      res.status(404).json({
        success: false,
        error: 'Not Found',
        message: 'Order not found',
      });
      return;
    }

    // Check authorization (user can only see their own orders)
    const isAdmin = req.user?.role === 'admin' || req.user?.role === 'super_admin';
    const isOwner = Boolean(req.user?.userId && order.userId === req.user.userId);

    if (!isAdmin && !isOwner) {
      res.status(403).json({
        success: false,
        error: 'Forbidden',
        message: 'Access denied',
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: order,
    });
  } catch (error) {
    logError('Get order error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to fetch order',
    });
  }
};

/**
 * Get order by order number
 * 
 * SECURITY FIX (HIGH-03): Public order tracking now requires secondary verification.
 * 
 * Authorization modes:
 * 1. Authenticated owner/admin: Full order data (no verification needed)
 * 2. Public tracking: Requires `phone` query param matching order's shippingPhone
 *    - Returns minimal tracking data only (no financial/sensitive info)
 *    - Uses timing-safe comparison to prevent enumeration
 *    - Returns generic error for both invalid order AND invalid phone
 */
export const getOrderByNumberHandler = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { orderNumber } = req.params;
    const verificationPhone = req.query.phone as string | undefined;
    
    if (!orderNumber) {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Order number is required',
      });
      return;
    }
    
    const order = await getOrderByNumber(orderNumber);

    // Check authentication and ownership
    const isAdmin = req.user?.role === 'admin' || req.user?.role === 'super_admin';
    const isOwner = Boolean(req.user?.userId && order?.userId === req.user.userId);

    // Authenticated owner or admin: return full order data
    if (order && (isAdmin || isOwner)) {
      res.status(200).json({
        success: true,
        data: order,
      });
      return;
    }

    // PUBLIC TRACKING: Requires phone verification
    // Use timing-safe verification to prevent enumeration attacks
    if (!verificationPhone) {
      // No phone provided - return error that doesn't reveal if order exists
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Phone number is required for order tracking',
      });
      return;
    }

    // Normalize phone numbers for comparison (remove spaces, dashes, leading zeros)
    const normalizePhone = (phone: string): string => {
      return phone.replace(/[\s\-()]/g, '').replace(/^(\+?20)?0?/, '');
    };

    // Perform verification (timing-safe: always compare even if order is null)
    const orderPhone = order?.shippingAddress?.phone || '';
    const normalizedOrderPhone = normalizePhone(orderPhone);
    const normalizedInputPhone = normalizePhone(verificationPhone);

    // Use timing-safe comparison to prevent timing attacks
    // Pad to same length and compare character by character
    const maxLen = Math.max(normalizedOrderPhone.length, normalizedInputPhone.length, 1);
    const paddedOrder = normalizedOrderPhone.padEnd(maxLen, '\0');
    const paddedInput = normalizedInputPhone.padEnd(maxLen, '\0');
    
    let match = true;
    for (let i = 0; i < maxLen; i++) {
      if (paddedOrder[i] !== paddedInput[i]) {
        match = false;
        // Continue comparing to ensure constant time
      }
    }

    // If order doesn't exist or phone doesn't match, return generic error
    // This prevents enumeration of order numbers
    if (!order || !match || !normalizedInputPhone) {
      res.status(404).json({
        success: false,
        error: 'Not Found',
        message: 'Order not found or phone number does not match',
      });
      return;
    }

    // Return MINIMAL public tracking data (no financial/sensitive info)
    // Only status, progress, and product names/images for tracking purposes
    res.status(200).json({
      success: true,
      data: {
        orderNumber: order.orderNumber,
        status: order.status,
        createdAt: order.createdAt,
        // Tracking info
        trackingNumber: (order as any).trackingNumber || null,
        // Minimal item info (name/image only - NO prices, quantities limited)
        items: order.items.map((item: any) => ({
          name: item.product?.nameEn || item.snapshotNameEn || item.productSnapshot?.nameEn,
          nameAr: item.product?.nameAr || item.snapshotNameAr || item.productSnapshot?.nameAr,
          quantity: item.quantity,
          image: item.product?.images?.[0]?.url || item.snapshotImage || item.productSnapshot?.image,
        })),
        // Shipping destination (city/governorate only - no full address or phone)
        shippingCity: order.shippingAddress?.city,
        shippingGovernorate: order.shippingAddress?.governorate,
      },
    });
  } catch (error) {
    logError('Get order by number error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to fetch order',
    });
  }
};

// Get user's orders
export const getMyOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
        message: 'Authentication required',
      });
      return;
    }

    // Resource-safety: clamp public pagination. Defaults/normal ranges unchanged.
    const rawPage = parseInt(req.query.page as string) || 1;
    const rawLimit = parseInt(req.query.limit as string) || 10;
    const page = Math.min(Math.max(1, rawPage), 10000);
    const limit = Math.min(Math.max(1, rawLimit), 100);

    const { orders, total } = await getUserOrders(req.user.userId, page, limit);

    res.status(200).json({
      success: true,
      data: orders,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    logError('Get my orders error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to fetch orders',
    });
  }
};

// Update order status (admin)
export const updateStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { status, notes } = req.body;

    if (!id || !status) {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'ID and status are required',
      });
      return;
    }

    const order = await updateOrderStatus(id, status, notes, { id: req.user?.userId ?? null, role: req.user?.role ?? 'admin' });

    res.status(200).json({
      success: true,
      message: 'Order status updated',
      data: order,
    });
  } catch (error) {
    logError('Update order status error', error);

    if (error instanceof Error && (error.message.includes('Cannot transition') || error.message.includes('Only shipped') || error.message.includes('Inventory inconsistent') || error.message.includes('Cannot cancel'))) {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to update order status',
    });
  }
};

// Update payment status (admin)
export const updatePayment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { paymentStatus, paymentDetails } = req.body;

    if (!id) {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Order ID is required',
      });
      return;
    }

    const order = await updatePaymentStatus(id, paymentStatus, paymentDetails, { id: req.user?.userId ?? null, role: req.user?.role ?? 'admin' });

    res.status(200).json({
      success: true,
      message: 'Payment status updated',
      data: order,
    });
  } catch (error) {
    logError('Update payment status error', error);
    if (error instanceof Error && (error.message.includes('Cannot transition') || error.message.includes('not found'))) {
      res.status(400).json({ success: false, error: 'Bad Request', message: error.message });
      return;
    }
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to update payment status',
    });
  }
};

// Add tracking info (admin)
export const addTracking = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { trackingNumber, carrier } = req.body;

    if (!id || !trackingNumber) {
      res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Order ID and tracking number are required',
      });
      return;
    }

    const order = await addTrackingInfo(id, trackingNumber, carrier ||'');

    res.status(200).json({
      success: true,
      message: 'Tracking info added',
      data: order,
    });
  } catch (error) {
    logError('Add tracking info error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to add tracking info',
    });
  }
};

// Get order statistics
export const getStats = async (req: Request, res: Response): Promise<void> => {
  try {
    const isAdmin = req.user?.role === 'admin' || req.user?.role === 'super_admin';
    const userId = isAdmin ? undefined : req.user?.userId;
    const stats = await getOrderStats(userId);

    res.status(200).json({
      success: true,
      data: stats,
    });
  } catch (error) {
    logError('Get order stats error', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to fetch statistics',
    });
  }
};

import { exportOrdersCSV } from '../services/order.service';

// GET /api/orders/export  (admin)
export const exportOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const startDate = req.query.startDate ? new Date(req.query.startDate as string) : undefined;
    const endDate   = req.query.endDate   ? new Date(req.query.endDate   as string) : undefined;
    const status    = req.query.status    as any;
    const paymentStatus = req.query.paymentStatus as any;

    const csv = await exportOrdersCSV({ status, paymentStatus, startDate, endDate });

    const filename = `orders-${new Date().toISOString().split('T')[0]}.csv`;
    res.setHeader('Content-Type',        'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send('\uFEFF' + csv); // BOM for Excel Arabic support
  } catch (err) {
    logError('exportOrders error', err);
    res.status(500).json({ success: false, message: 'Failed to export orders' });
  }
};
