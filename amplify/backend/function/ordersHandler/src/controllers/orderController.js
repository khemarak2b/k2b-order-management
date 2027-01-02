const orderDb = require("../db/orders");
const access = require("../access");
const { formatResponse } = require("/opt/nodejs/utils/responseFormatter");
const { toSnakeCase } = require("/opt/nodejs/utils/caseConverter");
const { generateFormattedOrderId } = require("../utils/idGenerator");
const { sendNotification } = require("../utils/notificationService");
const { validateStockAvailability } = require("../utils/stockValidationService");
const { validateCustomerPayment } = require("../utils/customerPayment");
const { notifyCustomerOfOrderUpdate } = require("/opt/nodejs/utils/orderUpdateNotification");
const {
  auditCustomerOrderEvent,
  buildOrderChanges,
  buildPaymentChanges,
} = require("../audit/customerOrderAudit");

exports.getOrder = async (req, res) => {
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({ error: "Order ID is required" });
    }

    const order = req.resource;

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    res.json(formatResponse(order));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
};

exports.getOrderByNumber = async (req, res) => {
  try {
    const { orderNumber } = req.params;

    if (!orderNumber) {
      return res.status(400).json({ error: "Order number is required" });
    }

    const order = req.resource;

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    res.json(formatResponse(order));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
};

exports.getOrders = async (req, res) => {
  try {
    const { userId } = req.params;

    if (!userId) {
      return res.status(400).json({ error: "User ID is required" });
    }

    const orders = await orderDb.getOrders(req.pool, userId, access.byUser(req));

    res.json(formatResponse(orders || []));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
};

exports.createOrder = async (req, res) => {
  try {
    // Any subtotal, tax, shipping, discount or total sent by the client is
    // ignored: createOrder prices every item from the database.
    const { userId, notes, shippingAddress, billingAddress, orderItems, items } = req.body;

    // Support both 'orderItems' and 'items' field names
    const finalOrderItems = orderItems || items;

    // Validation
    if (!userId) {
      return res.status(400).json({ error: "userId is required" });
    }
    if (!shippingAddress) {
      return res.status(400).json({ error: "shippingAddress is required" });
    }
    if (!Array.isArray(finalOrderItems) || finalOrderItems.length === 0) {
      return res.status(400).json({ error: "An order needs at least one item" });
    }

    await validateStockAvailability(req.pool, finalOrderItems, req.tenantId);

    const order = {
      user_id: String(req.actor.userId),
      order_number: generateFormattedOrderId(),
      status: "pending",
      currency_code: "AUD",
      notes: notes || null,
      shipping_address: shippingAddress,
      billing_address: billingAddress || shippingAddress,
      order_items: finalOrderItems.map((item) => toSnakeCase(item)),
    };

    // P3.11: priced for the buyer's organisation, as the catalogue showed them.
    const result = await orderDb.createOrder(req.pool, order, req.tenantId, req.actor.organisation?.id || null);

    // Send order confirmation email
    try {
      await sendOrderCreatedNotification(result, req.pool);
    } catch (err) {
      console.warn("[createOrder] Failed to send notification:", err.message);
      // Don't fail the request if notification fails
    }

    // Clear user's cart after order creation (ignore errors if cart doesn't exist)
    try {
      await orderDb.deleteCart(req.pool, String(req.actor.userId));
    } catch (err) {
      console.warn("[createOrder] Failed to clear cart:", err.message);
    }

    await auditCustomerOrderEvent(req, {
      eventType: "CUSTOMER_ORDER_CREATED",
      action: "CREATE",
      severity: "MEDIUM",
      order: result.order,
      changes: buildOrderChanges(null, result.order),
      metadata: { itemCount: result.items?.length || 0 },
    });

    res.status(201).json(formatResponse(result));
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code && { code: error.code }) });
    }

    console.error("[createOrder] Error:", error.message, error.stack);
    res.status(500).json({ error: "Internal server error" });
  }
};

exports.updateOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!id) {
      return res.status(400).json({ error: "Order ID is required" });
    }

    // Validate status transition
    const validStatuses = ["pending", "processing", "shipped", "delivered", "cancelled", "refunded"];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(", ")}` });
    }

    const currentOrder = req.resource;
    if (!currentOrder) {
      return res.status(404).json({ error: "Order not found" });
    }

    // Get current order to validate transition
    if (status) {
      const validTransitions = {
        pending: ["processing", "cancelled"],
        processing: ["shipped", "cancelled"],
        shipped: ["delivered"],
        delivered: ["refunded"],
        cancelled: [],
        refunded: [],
      };

      if (!validTransitions[currentOrder.status]?.includes(status)) {
        return res.status(400).json({
          error: `Cannot transition from ${currentOrder.status} to ${status}`,
        });
      }
    }

    const dbData = toSnakeCase({ ...req.body, id });
    const order = await orderDb.updateOrder(req.pool, dbData, req.tenantId);
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    await auditCustomerOrderEvent(req, {
      eventType: "CUSTOMER_ORDER_UPDATED",
      action: "UPDATE",
      severity: "MEDIUM",
      order,
      changes: buildOrderChanges(currentOrder, order),
    });

    await notifyCustomerOfOrderUpdate({
      pool: req.pool,
      previousOrder: currentOrder,
      updatedOrder: order,
      sendNotification,
      source: "customer-order-update",
    });

    res.status(200).json(formatResponse(order));
  } catch (error) {
    console.error("[updateOrder] Error:", error.message, error.stack);
    res.status(500).json({ error: "Internal server error" });
  }
};

// ========== PAYMENT METHODS ==========

exports.createPayment = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!orderId) {
      return res.status(400).json({ error: "Order ID is required" });
    }

    // Verify order exists
    const order = req.resource;
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    let validated;
    try {
      validated = validateCustomerPayment(order, req.body);
    } catch (error) {
      if (!error.status) throw error;
      console.warn("[createPayment] Rejected:", { orderId, reason: error.message });
      return res.status(error.status).json({ error: error.message });
    }

    const payment = await orderDb.createPayment(req.pool, {
      tenant_id: req.tenantId,
      order_id: order.id,
      payment_method: validated.paymentMethod,
      amount: validated.amount,
      status: "pending",
      payment_details: validated.paymentDetails,
    });
    await auditCustomerOrderEvent(req, {
      eventType: "CUSTOMER_ORDER_PAYMENT_CREATED",
      action: "CREATE_PAYMENT",
      category: "PAYMENT",
      severity: "HIGH",
      resourceType: "PAYMENT",
      order,
      payment,
      changes: buildPaymentChanges(null, payment),
    });

    res.status(201).json(formatResponse(payment));
  } catch (error) {
    console.error("[createPayment] Error:", error.message, error.stack);
    res.status(500).json({ error: "Internal server error" });
  }
};

exports.getPayments = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!orderId) {
      return res.status(400).json({ error: "Order ID is required" });
    }

    const payments = await orderDb.getPayments(req.pool, orderId);
    res.json(formatResponse(payments || []));
  } catch (error) {
    console.error("[getPayments] Error:", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};

exports.getPayment = async (req, res) => {
  try {
    const { orderId, paymentId } = req.params;

    if (!orderId || !paymentId) {
      return res.status(400).json({ error: "Order ID and Payment ID are required" });
    }

    const payment = await orderDb.getPayment(req.pool, paymentId, orderId);

    if (!payment) {
      return res.status(404).json({ error: "Payment not found" });
    }

    res.json(formatResponse(payment));
  } catch (error) {
    console.error("[getPayment] Error:", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * Send order created notification using notification service
 */
async function sendOrderCreatedNotification(orderResults, pool) {
  const { order } = orderResults;

  // Fetch user email from users table
  const client = await pool.connect();
  try {
    const schema = process.env.ENVIRONMENT;
    const result = await client.query(`SELECT email FROM ${schema}.users WHERE id = $1`, [order.user_id]);

    if (result.rows.length === 0) {
      throw new Error(`User not found for order ${order.id}`);
    }

    const user = result.rows[0];

    // Format dates in Australian format (DD/MM/YYYY)
    const formatAusDate = (date) => {
      if (!date) return null;
      return new Date(date).toLocaleDateString('en-AU');
    };

    await sendNotification({
      tenantId: order.tenant_id,
      to: user.email,
      subject: `Order Received #${order.order_number}`,
      template: "order-received",
      data: {
        orderId: order.id,
        orderNumber: order.order_number,
        userId: order.user_id,
        totalAmount: order.total_amount,
        subtotal: order.subtotal,
        taxAmount: order.tax_amount,
        shippingCost: order.shipping_cost,
        discountAmount: order.discount_amount,
        currencyCode: order.currency_code,
        shippingAddress: order.shipping_address,
        billingAddress: order.billing_address,
        notes: order.notes,
        createdAt: formatAusDate(order.created_at),
        updatedAt: formatAusDate(order.updated_at),
      },
    }, { pool });
  } finally {
    client.release();
  }
}
