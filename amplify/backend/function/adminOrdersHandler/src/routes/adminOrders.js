/**
 * Admin API Routes (Admin App only).
 *
 * A1.10: each route needs one permission from the proposed A1.5 matrix, and every query is limited to the
 * admin's tenant, so another tenant's order is a 404. HO admins and staff hold these; platform admins
 * don't (Q2), and inactive admins are refused.
 */

const express = require("express");
const router = express.Router();
const orderController = require("../controllers/orderController");
const access = require("../access");

const view = access.admin("orders.t1.view");
const createOnBehalf = access.admin("orders.t1.create_on_behalf");
const processOrder = access.admin("orders.t1.process");

// Orders endpoints
router.get("/", view, orderController.getAllOrders);
router.get("/order-number/:orderNumber", view, orderController.getOrderByOrderNumber);
router.get("/user/:userId", view, orderController.getOrders);
router.post("/", createOnBehalf, orderController.createOrder);
router.patch("/:orderId/items/:itemId", processOrder, orderController.updateOrderItemQuantity);
router.put("/:id", processOrder, orderController.updateOrder);
router.put("/:id/fulfill", processOrder, orderController.fulfillOrder);
router.delete("/:id", processOrder, orderController.deleteOrder);
router.get("/:id", view, orderController.getOrder);

// Payments sub-resource endpoints
router.post("/:orderId/payments", processOrder, orderController.createPayment);
router.get("/:orderId/payments", view, orderController.getPayments);
router.get("/:orderId/payments/:paymentId", view, orderController.getPayment);
router.put("/:orderId/payments/:paymentId", processOrder, orderController.updatePayment);

module.exports = router;
