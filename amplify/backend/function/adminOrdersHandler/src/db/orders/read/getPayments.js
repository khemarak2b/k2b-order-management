const getPayments = async (pool, orderId, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const query = `
      SELECT * FROM ${schema}.payments
      WHERE order_id = $1 AND tenant_id = $2
      ORDER BY created_at DESC
    `;

    const result = await client.query(query, [orderId, tenantId]);
    return result.rows;
  } finally {
    client.release();
  }
};

module.exports = getPayments;
