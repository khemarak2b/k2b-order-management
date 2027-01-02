// Only these order_items columns may be written. Prices, totals and the product
// a variant belongs to always come from the database, never from the client.
const CLIENT_ITEM_FIELDS = ["product_name", "variant_title", "selected_option", "image"];
const { loadBuyerPricing, resolveProfilePrices, PRICE_UNAVAILABLE_REASONS } = require("/opt/nodejs/utils/pricing");

const badRequest = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

/**
 * P3.11: prices each requested item for the buyer with the price resolver, exactly as the catalogue showed it: their
 * organisation's price profile version in force (lines, % and $ rules, the default rule, and quantity breaks on the
 * variant's total quantity in the order), otherwise the tenant's missing-price setting (D-23). Returns the rows to
 * insert, the order subtotal and the profile used.
 */
async function priceItems(client, schema, tenantId, buyerOrgId, orderItems) {
  const requested = orderItems.map((item) => {
    const variantId = Number(item.variant_id ?? item.variantId);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(variantId) || variantId <= 0) {
      throw badRequest("Each item needs a valid variantId");
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw badRequest("Each item needs a quantity of at least 1");
    }
    return { item, variantId, quantity };
  });

  const quantities = {};
  for (const { variantId, quantity } of requested) quantities[variantId] = (quantities[variantId] || 0) + quantity;
  const buyer = await loadBuyerPricing(client, { schema, tenantId, buyerOrgId });
  const prices = await resolveProfilePrices(client, {
    schema,
    tenantId,
    profileId: buyer.profileId,
    variantIds: Object.keys(quantities).map(Number),
    quantities,
    missing: buyer.missing,
  });
  const byId = new Map(prices.map((p) => [p.variantId, p]));
  const { rows: variantRows } = await client.query(
    `SELECT id, product_id FROM ${schema}.product_variants WHERE id = ANY($1::int[]) AND tenant_id = $2`,
    [Object.keys(quantities).map(Number), tenantId],
  );
  const products = new Map(variantRows.map((v) => [Number(v.id), v.product_id]));

  const items = [];
  let subtotalCents = 0;
  for (const { item, variantId, quantity } of requested) {
    const price = byId.get(variantId);
    if (!products.has(variantId) || !price || price.reason === PRICE_UNAVAILABLE_REASONS.NOT_FOUND) {
      throw badRequest(`Product variant ${variantId} not found`);
    }
    if (!price.available) {
      throw Object.assign(badRequest(`Variant ${variantId} isn't available to you`), { code: "PRICE_UNAVAILABLE" });
    }
    // Whole cents, so totals add up exactly.
    const lineCents = price.cents * quantity;
    subtotalCents += lineCents;

    const row = {
      product_id: products.get(variantId),
      variant_id: variantId,
      price: price.cents / 100,
      quantity,
      line_total: lineCents / 100,
    };
    for (const field of CLIENT_ITEM_FIELDS) {
      if (item[field] !== undefined) {
        row[field] = item[field];
      }
    }
    if (row.selected_option !== undefined && row.selected_option !== null) {
      row.selected_option = JSON.stringify(row.selected_option);
    }
    items.push(row);
  }

  return { items, subtotal: subtotalCents / 100, profileId: buyer.profileId };
}

/**
 * Creates an order and its items in `tenantId` (A1.10) for a buyer in organisation `buyerOrgId` (null for a
 * customer from before organisations). Items must be that tenant's variants, priced for the buyer.
 */
const createOrder = async (pool, data, tenantId, buyerOrgId = null) => {
  const { order_items, ...orderData } = data;
  if (!Array.isArray(order_items) || order_items.length === 0) {
    throw badRequest("An order needs at least one item");
  }

  if (!tenantId) throw new Error("createOrder needs the tenant");

  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    await client.query("BEGIN");

    const { items, subtotal, profileId } = await priceItems(client, schema, tenantId, buyerOrgId, order_items);
    const order = {
      ...orderData,
      tenant_id: tenantId,
      pricing_profile_id: profileId,
      subtotal,
      tax_amount: 0,
      shipping_cost: 0,
      discount_amount: 0,
      total_amount: subtotal,
    };

    const orderColumns = Object.keys(order);
    const placeholders = orderColumns.map((_, i) => `$${i + 1}`).join(", ");
    const resultOrders = await client.query(
      `INSERT INTO ${schema}.orders (${orderColumns.join(", ")})
       VALUES (${placeholders})
       RETURNING *`,
      Object.values(order),
    );
    const orderId = resultOrders.rows[0].id;

    const itemColumns = ["tenant_id", "order_id", "product_id", "variant_id", "price", "quantity", "line_total", ...CLIENT_ITEM_FIELDS];
    const values = [];
    const rows = items.map((item) => {
      const rowPlaceholders = itemColumns.map((column) => {
        values.push(column === "order_id" ? orderId : column === "tenant_id" ? tenantId : item[column] ?? null);
        return `$${values.length}`;
      });
      return `(${rowPlaceholders.join(",")})`;
    });

    const resultOrderItems = await client.query(
      `INSERT INTO ${schema}.order_items (${itemColumns.join(",")})
       VALUES ${rows.join(",")}
       RETURNING *`,
      values,
    );

    await client.query("COMMIT");
    return {
      order: resultOrders.rows[0],
      items: resultOrderItems.rows,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

module.exports = createOrder;
module.exports.CLIENT_ITEM_FIELDS = CLIENT_ITEM_FIELDS;
