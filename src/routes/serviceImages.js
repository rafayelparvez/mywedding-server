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
 * Loads the service and verifies the vendor owns it BEFORE multipart parsing,
 * so unauthorized callers never make the server buffer an upload.
 */
async function loadOwnedService(req, res, next) {
  try {
    const service = await findServiceById(req.params.id);
    if (!service) {
      return notFound(res, 'Service not found');
    }
    if (service.vendorId !== req.user.id) {
      return forbidden(res, 'You do not have access to this service');
    }
    req.service = service;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function serviceImageRoutes(app) {
  app.post(
    '/api/services/:id/image',
    imageUploadLimiter,
    requireVendor,
    loadOwnedService,
    uploadSingleImage,
    async (req, res, next) => {
      try {
        const { id } = req.params;
        const service = req.service;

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

        // Atomic guard: index (MAX_SERVICE_IMAGES - 1) must not exist yet, i.e.
        // the array currently has fewer than MAX_SERVICE_IMAGES elements. This
        // keeps the array within the validator's cap even under concurrent pushes.
        const lastIndex = `images.${MAX_SERVICE_IMAGES - 1}`;
        const result = await services.updateOne(
          { _id: service._id, [lastIndex]: { $exists: false } },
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
    }
  );

  // GET /api/services/:id/images — Get all images for a service.
  // Public (approved + active) services are visible to any authenticated user;
  // hidden services are restricted to their owner and admins (no IDOR leak).
  app.get('/api/services/:id/images', async (req, res, next) => {
    try {
      const { id } = req.params;

      const service = await findServiceById(id);
      if (!service) {
        return notFound(res, 'Service not found');
      }

      const isPublic = service.approved === true && service.status === 'active';
      const canViewHidden = service.vendorId === req.user.id || req.user.role === 'admin';
      if (!isPublic && !canViewHidden) {
        return notFound(res, 'Service not found');
      }

      res.status(200).json({ images: service.images || [] });
    } catch (err) {
      next(err);
    }
  });
}
