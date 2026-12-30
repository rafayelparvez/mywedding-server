import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { env } from './config/env.js';
import { authenticate } from './middleware/authenticate.js';
import { errorHandler } from './middleware/errorHandler.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { privateNoStore, securityHeaders } from './middleware/security.js';
import { healthRoutes } from './routes/health.js';
import { meRoutes } from './routes/me.js';
import { adminUsersRoutes } from './routes/adminUsers.js';
import { adminTransactionsRoutes } from './routes/adminTransactions.js';
import { profileRoutes } from './routes/profile.js';
import { publicServicesRoutes } from './routes/publicServices.js';
import { vendorServicesRoutes } from './routes/vendorServices.js';
import { adminServicesRoutes } from './routes/adminServices.js';
import { bookingsRoutes } from './routes/bookings.js';
import { vendorBookingsRoutes } from './routes/vendorBookings.js';
import { serviceImageRoutes } from './routes/serviceImages.js';
import { uploadRoutes } from './routes/upload.js';
import { planRoutes, subscriptionRoutes } from './routes/subscriptions.js';
import { paymentsRoutes, stripeWebhookRoutes } from './routes/payments.js';
import { dashboardsRoutes } from './routes/dashboards.js';

export function createApp() {
  const app = express();

  // Do not advertise the framework version.
  app.disable('x-powered-by');

  // Only trust X-Forwarded-For when explicitly configured (reverse proxy).
  if (env.TRUST_PROXY) app.set('trust proxy', env.TRUST_PROXY);

  // Helmet first (baseline hardening: no-sniff, frame denial, referrer,
  // HSTS in prod, DNS prefetch control, ...). CSP is off — this is a JSON
  // API, not a document server; securityHeaders below adds the API-specific
  // headers and wins on any overlap.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: false, // CORS config owns this (see below)
      // Match the existing policy: HSTS only in production (securityHeaders
      // below also sets it there; helmet's default would send it in dev too).
      strictTransportSecurity: env.isProduction ? undefined : false,
    })
  );

  app.use(securityHeaders);

  // Browser calls come from CLIENT_URL. Credentials are enabled because the
  // frontend may send cookies; the origin is the configured CLIENT_URL —
  // in production it is required, so wildcard CORS is structurally excluded.
  app.use(cors({ origin: env.CLIENT_URL, credentials: true }));

  // Broad request-flood protection for every API route, public or not.
  app.use('/api', apiLimiter);

  // Stripe webhook needs the RAW body for signature verification — it must be
  // registered before express.json, but after security headers/CORS/rate limit.
  stripeWebhookRoutes(app);

  // Bounded JSON bodies (uploads use multipart instead).
  app.use(express.json({ limit: '1mb' }));

  healthRoutes(app);

  // Public routes — must be registered before the /api authentication middleware.
  publicServicesRoutes(app);
  planRoutes(app);

  // Protect all other /api routes: verify the Better Auth JWT, then attach req.user.
  app.use('/api', authenticate);
  app.use('/api', privateNoStore);

  profileRoutes(app);
  subscriptionRoutes(app);
  paymentsRoutes(app);
  vendorServicesRoutes(app);
  adminServicesRoutes(app);
  adminUsersRoutes(app);
  adminTransactionsRoutes(app);
  dashboardsRoutes(app);
  meRoutes(app);

  // Vendor booking management MUST be registered before the customer
  // `/api/bookings/:id` route, otherwise "vendor" is treated as an id.
  vendorBookingsRoutes(app);

  // Customer booking routes — protected by authentication.
  bookingsRoutes(app);

  // Service image upload routes — protected by vendor authentication.
  serviceImageRoutes(app);

  // Generic upload route for all authenticated users (avatars, etc.)
  uploadRoutes(app);

  // 404: anything unmatched becomes a JSON error response (see errorHandler).
  app.use((req, res, next) => {
    const err = new Error(`Cannot ${req.method} ${req.url}`);
    err.status = 404;
    next(err);
  });

  // Centralized error handling — last middleware, catches routes + 404s above.
  app.use(errorHandler);

  return app;

  
}


const app = createApp();

export default app;

