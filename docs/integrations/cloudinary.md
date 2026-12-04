# Cloudinary (current image storage, rollback source during the R2 migration)

**Status: in use by design (`STORAGE_PROVIDER=cloudinary`, `NEXT_PUBLIC_IMAGE_STORAGE` unset). Credentials and preset not verified.** The R2 replacement is implemented but not cut over ([r2.md](r2.md)).

## Current paths
1. **Browser direct upload (admin forms)** — now through `frontend/src/lib/imageUpload.ts`. With `NEXT_PUBLIC_IMAGE_STORAGE` unset or `cloudinary`, the product and category forms POST to `https://api.cloudinary.com/v1_1/<NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME>/image/upload` with the unsigned preset `NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET` (folders `rawaqa/products`, `rawaqa/categories`) — identical to before.
2. **Server upload (Node only, multer)** — `backend/src/middleware/upload.middleware.ts` uses the Cloudinary SDK when `CLOUDINARY_ENABLED=true` and credentials exist, and `STORAGE_PROVIDER` is not `r2`.
3. **Deletion** — `removeImageFromStorage` and the ad controller first try R2 (`r2:` publicId or R2 URL); everything else is deleted from Cloudinary by `publicId` as before.

## References in data
`product_images.url`/`publicId`, `categories.image`, `ads.imageUrl`/`publicId`, `order_items.snapshotImage`, URLs in `site_contents.data`, and hard-coded fallback URLs in `frontend/src/lib/staticProducts.ts`.

## Role during migration
Cloudinary is never modified by the migration. It stays the rollback source until a separate, approved decommission ([r2.md](r2.md) §7).

## Limitations
The unsigned preset is visible in the browser bundle; restrict formats, size and folder in the Cloudinary console. Images uploaded via the browser path have no `publicId`, so the server cannot delete them from Cloudinary.
