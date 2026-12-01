const express = require("express");
const router = express.Router();
const orderController = require("../controllers/orderController");
const access = require("../access");
const orderDb = require("../db/orders");

// Customer App only (A1.10). Every order is looked up within the caller's scope from the permission
// matrix: their own orders, or their organisation's (A1.5). Another tenant's or user's order is a 404.
const view = access.customer("orders.t1.view");
const place = access.customer("orders.t1.place");
const pay = access.customer("payments.pay");

const loadOrder = (param) => access.load((req) => orderDb.getOrder(req.pool, req.params[param], access.byUser(req)));
const loadOrderByNumber = access.load((req) =>
  orderDb.getOrderByNumber(req.pool, req.params.orderNumber, access.byUser(req)),
);

/**
 * The only change a customer may make to their own order is cancelling it
 * while it is still pending. Any other status change, or any other field,
 * belongs to an admin through adminOrdersHandler.
 */
const allowCustomerCancelOnly = (req, res, next) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const otherFields = Object.keys(body).filter((key) => key !== "status");

  if (body.status !== "cancelled" || otherFields.length > 0) {
    return res.status(403).json({ error: "Customers can only cancel a pending order" });
  }
  if (req.resource?.status !== "pending") {
    return res.status(400).json({ error: `Cannot cancel an order that is ${req.resource?.status}` });
  }

  req.body = { status: "cancelled" };
  next();
};

// Deleting orders and changing payment records are admin actions.
const adminOnly = (req, res) => res.status(403).json({ error: "This action is not available to customers" });

// Orders endpoints. A customer places orders for themselves only.
router.get("/user/:userId", view, access.requireSelf((req) => req.params.userId), orderController.getOrders);
router.post("/", place, access.requireSelf((req) => req.body?.userId), orderController.createOrder);
router.get("/number/:orderNumber", view, loadOrderByNumber, orderController.getOrderByNumber);
// Cancelling needs both: the right to place orders, and to see this one. The last check sets the scope the order
// is loaded in, so a wholesaler buyer cancels only their own (PO Q5, 1 Dec), not a colleague's.
router.put("/:id", place, view, loadOrder("id"), allowCustomerCancelOnly, orderController.updateOrder);
router.delete("/:id", adminOnly);
router.get("/:id", view, loadOrder("id"), orderController.getOrder);

// Payments sub-resource endpoints
router.post("/:orderId/payments", pay, loadOrder("orderId"), orderController.createPayment);
router.get("/:orderId/payments", view, loadOrder("orderId"), orderController.getPayments);
router.get("/:orderId/payments/:paymentId", view, loadOrder("orderId"), orderController.getPayment);
router.put("/:orderId/payments/:paymentId", adminOnly);

module.exports = router;
