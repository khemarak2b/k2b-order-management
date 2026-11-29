const express = require("express");
const router = express.Router();
const invoiceController = require("../controllers/invoiceController");
const access = require("../access");

// Admin App only (A1.10). Each route needs one permission from the proposed A1.5 matrix, and every query
// is limited to the admin's tenant, so another tenant's invoice or order is a 404.
const view = access.admin("invoices.view");
const issue = access.admin("invoices.issue");
const recordPayments = access.admin("payments.record");

// Admin invoice routes
router.get("/", view, invoiceController.getAllInvoices);
router.get("/:id", view, invoiceController.getInvoice);
router.get("/user/:userId/invoices", view, invoiceController.getUserInvoices);
router.get("/order/:orderId", view, invoiceController.getInvoiceByOrder);

// Admin actions
router.post("/order/:orderId/generate", issue, invoiceController.generateInvoiceFromOrder);
router.get("/:id/pdf-download-url", view, invoiceController.getInvoicePDFDownloadUrl);
router.get("/order/:orderId/pdf-download-url", view, invoiceController.getInvoicePDFDownloadUrlByOrder);
router.put("/:id", issue, invoiceController.updateInvoice);
router.delete("/:id", issue, invoiceController.deleteInvoice);
// router.put("/:id/resend", invoiceController.sendInvoice); // TODO: Not yet implemented
// Record payment against invoice - inserts to invoice_payments table, syncs to order's payments table
router.post("/:id/payments", recordPayments, invoiceController.recordPayment);
router.get("/:id/payments", view, invoiceController.getInvoicePayments);
router.put("/:id/status", issue, invoiceController.updateInvoiceStatus);

// Bulk operations
// router.post("/bulk/generate", invoiceController.generateBulkInvoices); // TODO: Not yet implemented

module.exports = router;