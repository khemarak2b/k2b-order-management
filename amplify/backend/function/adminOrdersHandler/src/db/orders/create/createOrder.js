const { assertSafeColumns } = require("/opt/nodejs/utils/sqlColumns");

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

    const enrichedItems = [];

    for (const item of order_items || []) {
      const variantId = item.variant_id || item.variantId;

      if (!variantId) {
        throw new Error("Each order item must include a variant_id");
      }

      const variantQuery = `
        SELECT
          pv.id,
          pv.product_id,
          pv.title,
          -- D-24: the catalogue price is variant wholesale, then product wholesale,
          -- then the Shopify price (zero counts as unset), the same rule the
          -- Customer App charges. A pricing-profile override still wins.
          COALESCE(NULLIF(pv.wholesale_price, 0), NULLIF(p.wholesale_price, 0), pv.price) AS base_price,
          pv.currency_code,
          -- P3.1: the override is a fixed line in the profile's current version (the published one in force now).
          -- Rule lines (P3.3) are priced by the resolver (P3.6), not here.
          CASE WHEN l.price_type = 'FIXED' THEN round(l.value, 2) END AS override_price
        FROM ${schema}.product_variants pv
        JOIN ${schema}.products p ON p.id = pv.product_id
        LEFT JOIN LATERAL (
          SELECT v.id
          FROM ${schema}.price_profile_versions v
          WHERE v.profile_id = $2 AND v.tenant_id = $3 AND v.status = 'PUBLISHED' AND v.effective_from <= now()
          ORDER BY v.effective_from DESC, v.version_number DESC
          LIMIT 1
        ) cv ON true
        LEFT JOIN ${schema}.price_profile_lines l ON l.version_id = cv.id AND l.variant_id = pv.id
        WHERE pv.id = $1 AND pv.tenant_id = $3
      `;
      const variantResult = await client.query(variantQuery, [variantId, pricing_profile_id || null, tenantId]);

      if (variantResult.rows.length === 0) {
        throw badRequest(`Product variant ${variantId} not found`);
      }

      const variant = variantResult.rows[0];
      const resolvedPrice =
        variant.override_price !== null && variant.override_price !== undefined
          ? Number(variant.override_price)
          : Number(variant.base_price);
      const quantity = Number(item.quantity);

      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new Error(`Invalid quantity for variant ${variantId}`);
      }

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
          item.currency_code || item.currencyCode || variant.currency_code || orderSeed.currency_code || "AUD",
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
