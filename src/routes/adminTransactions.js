import { db } from "../config/db.js";
import { requireAdmin } from "../middleware/authorize.js";
import { transactions, TRANSACTION_STATUSES } from "../db/collections.js";
import { badRequest, toObjectId } from "../utils/services.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const SORT_FIELDS = ["createdAt", "amount"];

/**
 * Admin transaction monitoring — every route requires `requireAdmin`.
 * Returns raw transaction records (no payment secrets are stored on them)
 * enriched with the vendor's identity for display.
 */
export function adminTransactionsRoutes(app) {
  app.get("/api/admin/transactions", requireAdmin, async (req, res, next) => {
    try {
      const query = req.query;
      if (query.status !== undefined && !TRANSACTION_STATUSES.includes(query.status)) {
        return badRequest(res, `status must be one of: ${TRANSACTION_STATUSES.join(", ")}`);
      }
      if (query.vendorId !== undefined && typeof query.vendorId !== "string") {
        return badRequest(res, "vendorId must be a string");
      }

      let limit = DEFAULT_LIMIT;
      if (query.limit !== undefined) {
        limit = Number(query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
          return badRequest(res, `limit must be an integer between 1 and ${MAX_LIMIT}`);
        }
      }
      let offset = 0;
      if (query.offset !== undefined) {
        offset = Number(query.offset);
        if (!Number.isInteger(offset) || offset < 0) {
          return badRequest(res, "offset must be a non-negative integer");
        }
      }
      let sortBy = "createdAt";
      if (query.sortBy !== undefined) {
        if (!SORT_FIELDS.includes(query.sortBy)) {
          return badRequest(res, `sortBy must be one of: ${SORT_FIELDS.join(", ")}`);
        }
        sortBy = query.sortBy;
      }
      let sortOrder = "desc";
      if (query.sortOrder !== undefined) {
        if (query.sortOrder !== "asc" && query.sortOrder !== "desc") {
          return badRequest(res, 'sortOrder must be "asc" or "desc"');
        }
        sortOrder = query.sortOrder;
      }

      const where = {};
      if (query.status) where.status = query.status;
      if (query.vendorId) where.vendorId = query.vendorId;

      const [list, total] = await Promise.all([
        transactions
          .find(where)
          .sort({ [sortBy]: sortOrder === "asc" ? 1 : -1 })
          .skip(offset)
          .limit(limit)
          .toArray(),
        transactions.countDocuments(where),
      ]);

      // One batched read for vendor identity (read-only access to Better
      // Auth's user collection; no auth fields are exposed). User docs store
      // the identity as `_id` (ObjectId) — there is no `id` field — so the
      // string vendorIds must be coerced before querying.
      const vendorIds = [...new Set(list.map((t) => t.vendorId))];
      const vendorObjectIds = vendorIds.map((id) => toObjectId(id)).filter(Boolean);
      const vendors = vendorObjectIds.length
        ? await db
            .collection("user")
            .find({ _id: { $in: vendorObjectIds } }, { projection: { _id: 1, email: 1, name: 1 } })
            .toArray()
        : [];
      const vendorMap = new Map(
        vendors.map((u) => [u._id.toString(), { id: u._id.toString(), name: u.name, email: u.email }])
      );

      const enriched = list.map((t) => ({ ...t, vendor: vendorMap.get(t.vendorId) ?? null }));
      res.status(200).json({ transactions: enriched, total });
    } catch (err) {
      next(err);
    }
  });
}
