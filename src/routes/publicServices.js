
import { services } from "../db/collections.js";

import {
  badRequest,
  findServiceById,
  isNonEmptyString,
  notFound,
  withVendorNames,
} from "../utils/services.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const MAX_SEARCH_LENGTH = 100;
const MAX_CATEGORY_LENGTH = 100;
const MAX_LOCATION_LENGTH = 200;

const SORT_FIELDS = ["price", "createdAt"];

/**
 * Escape special RegExp characters.
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Validates public services query parameters.
 */
export function parsePublicOptions(query) {
  if (
    query.search !== undefined &&
    typeof query.search !== "string"
  ) {
    return { error: "search must be a string" };
  }

  if (query.category !== undefined) {
    if (
      !isNonEmptyString(query.category) ||
      query.category.trim().length > MAX_CATEGORY_LENGTH
    ) {
      return {
        error: `category must be a non-empty string of at most ${MAX_CATEGORY_LENGTH} characters`,
      };
    }
  }

  if (query.location !== undefined) {
    if (
      !isNonEmptyString(query.location) ||
      query.location.trim().length > MAX_LOCATION_LENGTH
    ) {
      return {
        error: `location must be a non-empty string of at most ${MAX_LOCATION_LENGTH} characters`,
      };
    }
  }

  if (
    query.sortBy !== undefined &&
    !SORT_FIELDS.includes(query.sortBy)
  ) {
    return {
      error: `sortBy must be one of: ${SORT_FIELDS.join(", ")}`,
    };
  }

  if (
    query.sortOrder !== undefined &&
    query.sortOrder !== "asc" &&
    query.sortOrder !== "desc"
  ) {
    return {
      error: 'sortOrder must be "asc" or "desc"',
    };
  }

  let limit = DEFAULT_LIMIT;

  if (query.limit !== undefined) {
    limit = Number(query.limit);

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_LIMIT
    ) {
      return {
        error: `limit must be an integer between 1 and ${MAX_LIMIT}`,
      };
    }
  }

  let offset = 0;

  if (query.offset !== undefined) {
    offset = Number(query.offset);

    if (!Number.isInteger(offset) || offset < 0) {
      return {
        error: "offset must be a non-negative integer",
      };
    }
  }

  // Only approved and active services are publicly visible.
  const where = {
    approved: true,
    status: "active",
  };

  const search = (query.search ?? "").trim();

  if (search.length > MAX_SEARCH_LENGTH) {
    return {
      error: `search must be at most ${MAX_SEARCH_LENGTH} characters`,
    };
  }

  if (search) {
    const regex = new RegExp(escapeRegExp(search), "i");

    where.$or = [
      { serviceName: { $regex: regex } },
      { category: { $regex: regex } },
      { description: { $regex: regex } },
      { location: { $regex: regex } },
    ];
  }

  if (query.category) {
    where.category = query.category.trim();
  }

  if (query.location) {
    where.location = query.location.trim();
  }

  return {
    where,
    limit,
    offset,
    sortBy: query.sortBy ?? "price",
    sortOrder: query.sortOrder ?? "asc",
  };
}

/**
 * Public services routes.
 */
export function publicServicesRoutes(app) {
  // GET /api/services
  // Returns approved and active services.
  app.get("/api/services", async (req, res, next) => {
    try {
      const options = parsePublicOptions(req.query);

      if (options.error) {
        return badRequest(res, options.error);
      }

      const list = await services
        .find(options.where)
        .sort({
          [options.sortBy]:
            options.sortOrder === "asc" ? 1 : -1,
        })
        .skip(options.offset)
        .limit(options.limit)
        .toArray();

      const total = await services.countDocuments(
        options.where
      );

      const populatedServices = await withVendorNames(list);

      return res.status(200).json({
        services: populatedServices,
        total,
      });
    } catch (error) {
      return next(error);
    }
  });

  // GET /api/services/:id
  // Returns a single approved and active service.
  app.get("/api/services/:id", async (req, res, next) => {
    try {
      const service = await findServiceById(req.params.id);

      if (
        !service ||
        service.approved !== true ||
        service.status !== "active"
      ) {
        return notFound(res);
      }

      const populatedService = await withVendorNames(service);

      return res.status(200).json(populatedService);
    } catch (error) {
      return next(error);
    }
  });
}
