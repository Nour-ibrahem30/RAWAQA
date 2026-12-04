import express, { Router } from 'express';
import { env } from '../config/env';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import { upload, handleMulterError } from '../middleware/upload.middleware';
import {
  uploadProductImages,
  deleteProductImage,
  setPrimaryImage,
  uploadDirect,
  uploadImageRaw,
} from '../controllers/upload.controller';

const router = Router();

// All upload routes require admin
router.use(authenticate, requireAdmin);

/**
 * POST /api/upload/image?folder=products|categories|ads|content
 * One image as the raw body (Content-Type: image/jpeg|png|webp…). Stored in R2.
 * Worker-compatible (no multer). Size limit: UPLOAD_MAX_FILE_SIZE.
 */
router.post(
  '/image',
  express.raw({ type: (req) => /^image\//i.test(String(req.headers['content-type'] || '')), limit: env.UPLOAD_MAX_FILE_SIZE || 15 * 1024 * 1024 }),
  uploadImageRaw,
  (err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large') { res.status(413).json({ success: false, message: 'File too large' }); return; }
    next(err);
  }
);

/**
 * POST /api/upload/direct
 * Upload files directly from device (up to 10 images)
 */
router.post(
  '/direct',
  upload.array('images', 10),
  uploadDirect,
  handleMulterError
);

/**
 * POST /api/upload/products/:id/images
 * Upload up to 10 images for a product
 */
router.post(
  '/products/:id/images',
  upload.array('images', 10),
  uploadProductImages,
  handleMulterError
);

/**
 * DELETE /api/upload/products/:id/images/:imageIndex
 * Remove a product image by index
 */
router.delete('/products/:id/images/:imageIndex', deleteProductImage);

/**
 * PUT /api/upload/products/:id/images/:imageIndex/primary
 * Set an image as the primary product image
 */
router.put('/products/:id/images/:imageIndex/primary', setPrimaryImage);

export default router;
