import { services } from '../db/collections.js';
import { findServiceById, MAX_SERVICE_IMAGES, badRequest, forbidden, notFound, withVendorNames } from '../utils/services.js';
import { requireVendor } from '../middleware/authorize.js';
import { uploadSingleImage } from '../middleware/upload.js';
import { imageUploadLimiter } from '../middleware/rateLimit.js';
import { uploadImage } from '../utils/imgbb.js';

/**
 * Service image upload routes.
 * Expects multipart/form-data with a file field named "image".
 * Validates file type and size, uploads to ImgBB, and updates the service
 * document with the hosted image URL.
 * A vendor can only upload images for their own services.
 */

/**
 * POST /api/services/:id/image — Upload an image for a service.
 * The service must exist and belong to the authenticated vendor.
 * The role check runs before multipart parsing so unauthorized callers
 * never reach the upload path.
 */
export function serviceImageRoutes(app) {
  app.post('/api/services/:id/image', imageUploadLimiter, requireVendor, uploadSingleImage, async (req, res, next) => {
    try {
      const { id } = req.params;

      const service = await findServiceById(id);
      if (!service) {
        return notFound(res, 'Service not found');
      }

      // Check authorization — vendor can only manage their own service images
      if (service.vendorId !== req.user.id) {
        return forbidden(res, 'You do not have access to this service');
      }

      if (!req.file) {
        return badRequest(res, 'No image file provided');
      }

      // The schema caps images at MAX_SERVICE_IMAGES — guard before pushing
      // so the array never exceeds the validator (which would 500).
      const existingImages = service.images || [];
      if (existingImages.length >= MAX_SERVICE_IMAGES) {
        return badRequest(res, `A service can have at most ${MAX_SERVICE_IMAGES} images`);
      }

      // Upload to ImgBB
      // multer exposes the declared type as `mimetype` (lowercase).
      const hostedUrl = await uploadImage(req.file.buffer, req.file.mimetype);

      // Atomic guard: `images.10` must not exist (fewer than 10 elements),
      // so the array can never exceed the validator's cap even under races.
      const result = await services.updateOne(
        { _id: service._id, 'images.10': { $exists: false } },
        { $push: { images: hostedUrl } }
      );
      if (result.matchedCount === 0) {
        return badRequest(res, `A service can have at most ${MAX_SERVICE_IMAGES} images`);
      }

      const updatedService = await findServiceById(id);
      res.status(200).json({ image: hostedUrl, service: await withVendorNames(updatedService) });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/services/:id/images — Get all images for a service
  app.get('/api/services/:id/images', async (req, res, next) => {
    try {
      const { id } = req.params;

      const service = await findServiceById(id);
      if (!service) {
        return notFound(res, 'Service not found');
      }

      res.status(200).json({ images: service.images || [] });
    } catch (err) {
      next(err);
    }
  });
}
