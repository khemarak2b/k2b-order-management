const { assertSafeColumns } = require("/opt/nodejs/utils/sqlColumns");
const { resolveProfilePrices, MISSING_PRICE, PRICE_UNAVAILABLE_REASONS } = require("/opt/nodejs/utils/pricing");

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

/**
 * Creates an order for a customer of `tenantId` (A1.10): the customer, every variant and the pricing
 * profile must be that tenant's.
 */
const createOrder = async (pool, data, tenantId) => {
  if (!tenantId) throw new Error("createOrder needs the tenant");
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const {
      order_items,
      pricing_profile_id,
      tax_amount = 0,
      shipping_cost = 0,
      discount_amount = 0,
      ...orderSeed
    } = data;

    const normalizedTaxAmount = Number(tax_amount) || 0;
    const normalizedShippingCost = Number(shipping_cost) || 0;
    const normalizedDiscountAmount = Number(discount_amount) || 0;

    await client.query("BEGIN");

    // orders.user_id is text with no foreign key, so the customer's tenant is checked here.
    const customer = await client.query(`SELECT 1 FROM ${schema}.users WHERE id::text = $1 AND tenant_id = $2`, [
      String(orderSeed.user_id),
      tenantId,
    ]);
    if (customer.rows.length === 0) throw badRequest("Customer not found");
    if (pricing_profile_id) {
      const profile = await client.query(`SELECT 1 FROM ${schema}.pricing_profiles WHERE id = $1 AND tenant_id = $2`, [
        pricing_profile_id,
        tenantId,
      ]);
      if (profile.rows.length === 0) throw badRequest("Pricing profile not found");
    }

    const items = (order_items || []).map((item) => {
      const variantId = Number(item.variant_id || item.variantId);
      if (!variantId) throw new Error("Each order item must include a variant_id");
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) throw new Error(`Invalid quantity for variant ${variantId}`);
      return { item, variantId, quantity };
    });

    // P3.6: the resolver prices every line at the chosen profile's version in force now: fixed lines, % and $ rules,
    // the version's default rule and quantity breaks (on the variant's total quantity in the order). A variant the
    // profile doesn't price, or an order with no profile, is charged the catalogue price (D-24), as before.
    const quantities = {};
    for (const { variantId, quantity } of items) quantities[variantId] = (quantities[variantId] || 0) + quantity;
    const resolved = new Map();
    if (items.length > 0) {
      const prices = await resolveProfilePrices(client, {
        schema,
        tenantId,
        profileId: pricing_profile_id || null,
        variantIds: items.map((i) => i.variantId),
        quantities,
        missing: MISSING_PRICE.BASE_PRICE,
      });
      for (const p of prices) resolved.set(p.variantId, p);
    }
    const { rows: variantRows } = items.length
      ? await client.query(
          `SELECT id, product_id, title FROM ${schema}.product_variants WHERE id = ANY($1::int[]) AND tenant_id = $2`,
          [[...resolved.keys()], tenantId],
        )
      : { rows: [] };
    const variants = new Map(variantRows.map((v) => [Number(v.id), v]));

    const enrichedItems = [];

    for (const { item, variantId, quantity } of items) {
      const price = resolved.get(variantId);
      const variant = variants.get(variantId);
      if (!variant || price.reason === PRICE_UNAVAILABLE_REASONS.NOT_FOUND) {
        throw badRequest(`Product variant ${variantId} not found`);
      }
      if (!price.available) throw badRequest(`Variant ${variantId} has no valid price on this profile`);
      const resolvedPrice = Number(price.price);

      enrichedItems.push({
        tenant_id: tenantId,
        order_id: null,
        product_id: item.product_id || item.productId || variant.product_id,
        variant_id: variant.id,
        product_name: item.product_name || item.productName,
        variant_title: item.variant_title || item.variantTitle || variant.title,
        image: item.image || null,
        selected_option: item.selected_option || item.selectedOption || null,
        quantity,
        price: resolvedPrice,
        currency_code:
          item.currency_code || item.currencyCode || price.currencyCode || orderSeed.currency_code || "AUD",
        line_total: resolvedPrice * quantity,
      });
    }

    const subtotal = enrichedItems.reduce((sum, item) => sum + Number(item.line_total), 0);
    const totalAmount = subtotal + normalizedTaxAmount + normalizedShippingCost - normalizedDiscountAmount;

    const orderData = {
      ...orderSeed,
      tenant_id: tenantId,
      pricing_profile_id: pricing_profile_id || null,
      subtotal,
      tax_amount: normalizedTaxAmount,
      shipping_cost: normalizedShippingCost,
      discount_amount: normalizedDiscountAmount,
      total_amount: totalAmount,
    };

    // orderSeed comes from the request body, so refuse anything that is not a plain column name.
    const orderColumns = assertSafeColumns(Object.keys(orderData));
    const orderValues = Object.values(orderData);
    const orderPlaceholders = orderColumns.map((_, index) => `$${index + 1}`).join(", ");

    const orderInsertResult = await client.query(
      `
        INSERT INTO ${schema}.orders (${orderColumns.join(", ")})
        VALUES (${orderPlaceholders})
        RETURNING *
      `,
      orderValues,
    );

    const order = orderInsertResult.rows[0];
    const orderId = order.id;

    let insertedItems = [];
    if (enrichedItems.length > 0) {
      const itemColumns = Object.keys(enrichedItems[0]);
      const itemValues = [];
      const itemPlaceholders = enrichedItems
        .map((item) => {
          const rowPlaceholders = itemColumns.map((column) => {
            const value = column === "order_id" ? orderId : item[column];
            itemValues.push(value);
            return `$${itemValues.length}`;
          });

          return `(${rowPlaceholders.join(", ")})`;
        })
        .join(", ");

      const itemInsertResult = await client.query(
        `
          INSERT INTO ${schema}.order_items (${itemColumns.join(", ")})
          VALUES ${itemPlaceholders}
          RETURNING *
        `,
        itemValues,
      );

      insertedItems = itemInsertResult.rows;
    }

    await client.query("COMMIT");
    return {
      order,
      items: insertedItems,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

module.exports = createOrder;
