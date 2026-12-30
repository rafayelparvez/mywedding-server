import { authAdapter } from "../auth/index.js";
import { requireAdmin, requireUser, requireVendor } from "../middleware/authorize.js";
import { bookings, services, transactions } from "../db/collections.js";
import { subscriptionInfo } from "../payments/subscriptions.js";
import { statusFilter } from "../utils/bookings.js";
import { withVendorNames } from "../utils/services.js";

/**
 * Role-specific dashboards. Every number is computed from real database
 * records — nothing is hardcoded or fabricated.
 */

const RECENT_LIMIT = 5;

function countStatus(field, value, status) {
  return bookings.countDocuments({ [field]: value, status: statusFilter(status) });
}

export function dashboardsRoutes(app) {
  // Customer dashboard — bookings of the authenticated customer.
  app.get("/api/dashboard/customer", requireUser, async (req, res, next) => {
    try {
      const customerId = req.user.id;
      const [totalBookings, pending, accepted, rejected, cancelled, recentBookings] =
        await Promise.all([
          bookings.countDocuments({ customerId }),
          countStatus("customerId", customerId, "pending"),
          countStatus("customerId", customerId, "accepted"),
          countStatus("customerId", customerId, "rejected"),
          countStatus("customerId", customerId, "cancelled"),
          bookings.find({ customerId }).sort({ createdAt: -1 }).limit(RECENT_LIMIT).toArray(),
        ]);

      res.status(200).json({
        stats: {
          totalBookings,
          pendingBookings: pending,
          acceptedBookings: accepted,
          rejectedBookings: rejected,
          cancelledBookings: cancelled,
          rejectedOrCancelledBookings: rejected + cancelled,
        },
        recentBookings,
      });
    } catch (err) {
      next(err);
    }
  });

  // Vendor dashboard — own services, bookings and subscription state.
  app.get("/api/dashboard/vendor", requireVendor, async (req, res, next) => {
    try {
      const vendorId = req.user.id;
      const [
        totalServices,
        activeServices,
        pendingApproval,
        inactiveServices,
        totalBookings,
        pending,
        accepted,
        rejected,
        cancelled,
        recentBookings,
      ] = await Promise.all([
        services.countDocuments({ vendorId }),
        services.countDocuments({ vendorId, status: "active" }),
        services.countDocuments({ vendorId, approved: { $ne: true } }),
        services.countDocuments({ vendorId, status: "inactive" }),
        bookings.countDocuments({ vendorId }),
        countStatus("vendorId", vendorId, "pending"),
        countStatus("vendorId", vendorId, "accepted"),
        countStatus("vendorId", vendorId, "rejected"),
        countStatus("vendorId", vendorId, "cancelled"),
        bookings.find({ vendorId }).sort({ createdAt: -1 }).limit(RECENT_LIMIT).toArray(),
      ]);

      res.status(200).json({
        stats: {
          totalServices,
          activeServices,
          pendingApprovalServices: pendingApproval,
          inactiveServices,
          totalBookings,
          pendingBookings: pending,
          acceptedBookings: accepted,
          rejectedBookings: rejected,
          cancelledBookings: cancelled,
        },
        subscription: subscriptionInfo(req.user),
        recentBookings,
      });
    } catch (err) {
      next(err);
    }
  });

  // Admin dashboard — platform-wide statistics + recent activity.
  app.get("/api/dashboard/admin", requireAdmin, async (req, res, next) => {
    try {
      const adapter = await authAdapter();
      const whereUsers = [];
      const countUsers = (where) => adapter.count({ model: "user", where });

      const [
        totalUsers,
        totalVendors,
        totalCustomers,
        blockedUsers,
        totalServices,
        pendingApprovals,
        activeServices,
        totalBookings,
        pending,
        accepted,
        rejected,
        cancelled,
        transactionAgg,
        recentUsers,
        recentServices,
        recentBookings,
        recentTransactions,
      ] = await Promise.all([
        countUsers([]),
        countUsers([{ field: "role", value: "vendor" }]),
        countUsers([{ field: "role", value: "user" }]),
        countUsers([{ field: "isBlocked", value: true }]),
        services.countDocuments({}),
        services.countDocuments({ approved: { $ne: true } }),
        services.countDocuments({ status: "active" }),
        bookings.countDocuments({}),
        bookings.countDocuments({ status: statusFilter("pending") }),
        bookings.countDocuments({ status: statusFilter("accepted") }),
        bookings.countDocuments({ status: statusFilter("rejected") }),
        bookings.countDocuments({ status: statusFilter("cancelled") }),
        transactions
          .aggregate([{ $group: { _id: "$status", count: { $sum: 1 }, amount: { $sum: "$amount" } } }])
          .toArray(),
        adapter.findMany({
          model: "user",
          where: whereUsers,
          limit: RECENT_LIMIT,
          sortBy: { field: "createdAt", direction: "desc" },
        }),
        services.find({}).sort({ createdAt: -1 }).limit(RECENT_LIMIT).toArray(),
        bookings.find({}).sort({ createdAt: -1 }).limit(RECENT_LIMIT).toArray(),
        transactions.find({}).sort({ createdAt: -1 }).limit(RECENT_LIMIT).toArray(),
      ]);

      const transactionStats = { pending: 0, succeeded: 0, failed: 0, refunded: 0 };
      let totalTransactions = 0;
      let succeededAmount = 0;
      for (const row of transactionAgg) {
        const count = row.count ?? 0;
        totalTransactions += count;
        if (Object.hasOwn(transactionStats, row._id)) transactionStats[row._id] = count;
        if (row._id === "succeeded") succeededAmount = row.amount ?? 0;
      }

      res.status(200).json({
        stats: {
          totalUsers,
          totalCustomers,
          totalVendors,
          blockedUsers,
          totalServices,
          pendingServiceApprovals: pendingApprovals,
          activeServices,
          totalBookings,
          pendingBookings: pending,
          acceptedBookings: accepted,
          rejectedBookings: rejected,
          cancelledBookings: cancelled,
          totalTransactions,
          transactionStats,
          // All plans are billed in USD (see src/payments/plans.js).
          succeededTransactionAmount: succeededAmount,
          currency: "USD",
        },
        recent: {
          users: recentUsers,
          services: await withVendorNames(recentServices),
          bookings: recentBookings,
          transactions: recentTransactions,
        },
      });
    } catch (err) {
      next(err);
    }
  });
}
