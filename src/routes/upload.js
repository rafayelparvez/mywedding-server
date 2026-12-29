import { uploadSingleImage } from '../middleware/upload.js';
import { imageUploadLimiter } from '../middleware/rateLimit.js';
import { uploadImage } from '../utils/imgbb.js';

/**
 * Generic image upload endpoint for profile avatars, service images, etc.
 * Returns the hosted ImgBB URL.
 * Already authenticated by the app-level `authenticate` mount on /api —
 * no per-route auth middleware needed here.
 */
export function uploadRoutes(app) {
  // POST /api/upload/image — Upload a single image to ImgBB
  app.post('/api/upload/image', imageUploadLimiter, uploadSingleImage, async (req, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: { status: 400, message: 'No image file provided' } });
      }

      // Upload to ImgBB
      const hostedUrl = await uploadImage(req.file.buffer, req.file.mimetype);

      res.status(200).json({ url: hostedUrl });
    } catch (err) {
      next(err);
    }
  });
}
