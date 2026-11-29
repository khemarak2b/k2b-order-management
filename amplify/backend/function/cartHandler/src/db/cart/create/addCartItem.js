const { pickColumns } = require("/opt/nodejs/utils/sqlColumns");
const { CART_ITEM_INSERT_COLUMNS } = require("../columns");


// A1.4: cart lines must be the cart's tenant's products and variants. Another tenant's is a bad request.
const asBadProduct = (err) =>
  err?.code === "23503" && /fk_cart_items_(product|variant)/.test(err.constraint || err.message || "")
    ? Object.assign(new Error("Product or variant not found"), { status: 400 })
    : err;
/** Adds an item to the user's cart in `tenantId` (A1.10), creating the cart if needed. */
const addCartItem = async (pool, userId, itemData, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    await client.query("BEGIN");

    // Get or create cart for user
    const cartResult = await client.query(`SELECT id FROM ${schema}.carts WHERE user_id = $1 AND tenant_id = $2`, [
      userId,
      tenantId,
    ]);

    let cartId;

    if (cartResult.rows.length === 0) {
      // Create cart if doesn't exist
      const newCartResult = await client.query(
        `INSERT INTO ${schema}.carts (tenant_id, user_id) VALUES ($1, $2) RETURNING id`,
        [tenantId, userId],
      );
      cartId = newCartResult.rows[0].id;
    } else {
      cartId = cartResult.rows[0].id;
      // Update cart's updated_at timestamp
      await client.query(`UPDATE ${schema}.carts SET updated_at = NOW() WHERE id = $1`, [cartId]);
    }

    // Add item to cart. Only known columns: the keys come from the request body.
    const fields = pickColumns(itemData, CART_ITEM_INSERT_COLUMNS);
    const cols = Object.keys(fields);
    if (cols.length === 0) {
      throw Object.assign(new Error("No cart item fields to add"), { status: 400 });
    }
    const vals = Object.values(fields);

    const result = await client.query(
      `
      INSERT INTO ${schema}.cart_items (tenant_id, cart_id, ${cols.join(", ")})
      VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(", ")})
      RETURNING *
      `,
      [tenantId, cartId, ...vals]
    );

    await client.query("COMMIT");
    return result.rows[0];
  } catch (err) {
    await client.query("ROLLBACK");
    throw asBadProduct(err);
  } finally {
    client.release();
  }
};

module.exports = addCartItem;
