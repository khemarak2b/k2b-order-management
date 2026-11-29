/**
 * One order with its items and payments, if it is within `scope` ((alias, params) => SQL, A1.10).
 */
const getOrder = async (pool, id, scope) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const params = [id];
    const inScope = scope("o", params);
    const orderResult = await client.query(
      `
        SELECT
          o.*,
          CASE
            WHEN o.created_by_admin AND o.created_by_admin_id IS NOT NULL
              THEN TRIM(COALESCE(au.first_name, '') || ' ' || COALESCE(au.last_name, ''))
            ELSE NULL
          END AS created_by_admin_name,
          au.email AS created_by_admin_email
        FROM ${schema}.orders o
        LEFT JOIN ${schema}.admin_users au ON au.id = o.created_by_admin_id
        WHERE o.id = $1 AND ${inScope}
      `,
      params,
    );

    if (orderResult.rows.length === 0) {
      return null;
    }

    const order = orderResult.rows[0];

    // Get order items
    const orderItemsResult = await client.query(
      `SELECT * FROM ${schema}.order_items
             WHERE order_id = $1
             ORDER BY id ASC`,
      [id],
    );

    // Get payments
    const paymentsResult = await client.query(
      `SELECT * FROM ${schema}.payments
             WHERE order_id = $1
             ORDER BY created_at DESC`,
      [id],
    );

    return {
      ...order,
      items: orderItemsResult.rows,
      payments: paymentsResult.rows,
    };
  } finally {
    client.release();
  }
};

module.exports = getOrder;
