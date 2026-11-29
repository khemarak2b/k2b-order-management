const express = require("express");
const router = express.Router();
const cartController = require("../controllers/cartController");
const access = require("../access");

// Customer App only (A1.10). A cart is how a customer places an order, so it needs orders.t1.place, and
// it is always the caller's own, in their tenant.
const place = access.customer("orders.t1.place");
const ownParam = access.requireSelf((req) => req.params.userId);
const ownBody = access.requireSelf((req) => req.body?.userId);

// Cart endpoints
router.get("/:userId", place, ownParam, cartController.getCart);
router.post("/", place, ownBody, cartController.createCart);
router.post("/:userId/items", place, ownParam, cartController.addCartItem);
router.put("/:userId/items/:itemId", place, ownParam, cartController.updateCartItem);
router.delete("/:userId/items/:itemId", place, ownParam, cartController.deleteCartItem);
router.delete("/:userId", place, ownParam, cartController.deleteCart);

module.exports = router;
