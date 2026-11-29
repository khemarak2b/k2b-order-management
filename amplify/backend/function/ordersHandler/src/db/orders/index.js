const {
  getOrder,
  getOrderByNumber,
  getOrders,
  getCart,
  getPayment,
  getPayments,
} = require("./read");
// Cart writes live in cartHandler.
const { createOrder, createPayment } = require("./create");
const { updateOrder } = require("./update");
const { deleteCart, deleteCartItem } = require("./delete");

module.exports = {
  getOrder,
  getOrderByNumber,
  getOrders,
  getCart,
  getPayment,
  getPayments,
  deleteCart,
  deleteCartItem,
  createOrder,
  createPayment,
  updateOrder,
};
