const { pickColumns } = require("/opt/nodejs/utils/sqlColumns");

// A customer may only cancel their own order (see allowCustomerCancelOnly);
// the request body reaches this query, so no other column can be set here.
const CUSTOMER_ORDER_COLUMNS = ["status"];

// A1.10: only an order of `tenantId`, which the route has already loaded within the caller's scope.
const updateOrder = async (pool, data, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const { id } = data;
    const fields = pickColumns(data, CUSTOMER_ORDER_COLUMNS);
    const columns = Object.keys(fields);
    const values = Object.values(fields);

    if (columns.length === 0) {
      throw new Error("No fields to update");
    }

    const setClause = columns.map((col, i) => `${col} = $${i + 1}`).join(", ");

    const query = `
            UPDATE ${schema}.orders
            SET ${setClause}, updated_at = NOW()
            WHERE id = $${columns.length + 1} AND tenant_id = $${columns.length + 2}
            RETURNING *
        `;

    const result = await client.query(query, [...values, id, tenantId]);
    return result.rows[0] || null;
  } finally {
    client.release();
  }
};

module.exports = updateOrder;
