const { pickColumns } = require("/opt/nodejs/utils/sqlColumns");
const { CART_ITEM_INSERT_COLUMNS } = require("../columns");


// A1.4: cart lines must be the cart's tenant's products and variants. Another tenant's is a bad request.
const asBadProduct = (err) =>
  err?.code === "23503" && /fk_cart_items_(product|variant)/.test(err.constraint || err.message || "")
    ? Object.assign(new Error("Product or variant not found"), { status: 400 })
    : err;
/** Creates (or reuses) the user's cart in `tenantId` (A1.10) and adds the items. */
const createCart = async (pool, data, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const { user_id } = data.cart;

    if (!user_id) {
      throw new Error("user_id is required");
    }

    await client.query("BEGIN");

    /* ---------- CHECK IF CART EXISTS FOR USER ---------- */
    const existingCartResult = await client.query(
      `SELECT id FROM ${schema}.carts WHERE user_id = $1 AND tenant_id = $2`,
      [user_id, tenantId],
    );

    let cartId;
    let cart;
    let cartCreated = false;

    if (existingCartResult.rows.length > 0) {
      // Cart exists, use existing cart
      cartId = existingCartResult.rows[0].id;
      const cartResult = await client.query(`SELECT * FROM ${schema}.carts WHERE id = $1`, [cartId]);
      cart = cartResult.rows[0];
    } else {
      // Create new cart
      const resultCarts = await client.query(
        `INSERT INTO ${schema}.carts (tenant_id, user_id) VALUES ($1, $2) RETURNING *`,
        [tenantId, user_id],
      );
      cart = resultCarts.rows[0];
      cartId = cart.id;
      cartCreated = true;
    }

    /* ---------- INSERT CART ITEMS ---------- */
    let items = [];
    if (data.cart_items && data.cart_items.length > 0) {
      // Item keys come from the request body, so keep only known columns.
      // Columns follow the first item, as before, so omitted ones keep their defaults.
      data.cart_items = data.cart_items.map((item) => pickColumns(item, CART_ITEM_INSERT_COLUMNS));
      const columnsCartItems = ["tenant_id", "cart_id", ...Object.keys(data.cart_items[0])];

      const valuesCartItems = [];
      const placeholdersItems = data.cart_items
        .map((item) => {
          const rowPlaceholders = columnsCartItems.map((col) => {
            let value;
            if (col === "tenant_id") {
              value = tenantId;
            } else if (col === "cart_id") {
              value = cartId;
            } else {
              value = item[col] === undefined ? null : item[col];
            }
            valuesCartItems.push(value);
            return `$${valuesCartItems.length}`;
          });
          return `(${rowPlaceholders.join(",")})`;
        })
        .join(",");

      const queryItems = `
        INSERT INTO ${schema}.cart_items (${columnsCartItems.join(",")})
        VALUES ${placeholdersItems}
        RETURNING *
      `;

      const resultItems = await client.query(queryItems, valuesCartItems);
      items = resultItems.rows;
    }

    await client.query("COMMIT");
    return {
      cart,
      items,
      cartCreated,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw asBadProduct(err);
  } finally {
    client.release();
  }
};

module.exports = createCart;
