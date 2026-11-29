const { assertSafeColumns } = require("/opt/nodejs/utils/sqlColumns");

// A1.10: only an order of the admin's tenant.
const updateOrder = async (pool, data, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    // The tenant never changes through an update (A1.10).
    const { id, tenant_id: _tenant, ...fields } = data;
    // Keys come from the request body, so refuse anything that is not a plain column name.
    const columns = assertSafeColumns(Object.keys(fields));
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
