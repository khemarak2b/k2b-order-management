const getPayment = async (pool, paymentId, orderId, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const query = `
      SELECT * FROM ${schema}.payments
      WHERE id = $1 AND order_id = $2 AND tenant_id = $3
    `;

    const result = await client.query(query, [paymentId, orderId, tenantId]);
    return result.rows[0] || null;
  } finally {
    client.release();
  }
};

module.exports = getPayment;
