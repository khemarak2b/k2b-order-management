const express = require("express");
const router = express.Router();
const invoiceController = require("../controllers/invoiceController");
const access = require("../access");
const { createOwnershipMiddleware } = require("/opt/nodejs/middleware/authorizationMiddleware");
const invoiceDb = require("../db/invoices");

// Customer App only (A1.10): invoices.view, looked up in the caller's tenant and then checked to be the
// caller's own. An organisation-wide view waits for the seller and buyer columns (S7).
const view = access.customer("invoices.view");
router.use(view);
router.use((req, res, next) => {
  req.isCustomerInvoiceRequest = true;
  next();
});

// Middleware for invoice ownership
const requireInvoiceOwnership = createOwnershipMiddleware(async (req) =>
  invoiceDb.getInvoice(req.pool, req.params.id, req.tenantId),
);
const requireInvoiceOrderOwnership = createOwnershipMiddleware(async (req) =>
  invoiceDb.getInvoiceByOrder(req.pool, req.params.orderId, req.tenantId),
);

const requireParamUserIdMatch = access.requireSelf((req) => req.params.userId);

// User invoice routes
router.get("/user/:userId", requireParamUserIdMatch, invoiceController.getUserInvoices);
router.get("/order/:orderId", requireInvoiceOrderOwnership, invoiceController.getInvoiceByOrder);
router.get("/order/:orderId/pdf-download-url", requireInvoiceOrderOwnership, invoiceController.getInvoicePDFDownloadUrlByOrder);
router.get("/:id/pdf-download-url", requireInvoiceOwnership, invoiceController.getInvoicePDFDownloadUrl);
router.get("/:id", requireInvoiceOwnership, invoiceController.getInvoice);

module.exports = router;