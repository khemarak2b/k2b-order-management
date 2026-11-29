// A1.10: payments of an invoice of `tenantId`.
const getInvoicePayments = async (pool, invoiceId, options = {}, tenantId) => {
  if (!tenantId) throw new Error("getInvoicePayments needs the tenant");
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;
  const { limit = 50, offset = 0 } = options;

  try {
    // Get payment history with pagination
    const paymentsResult = await client.query(
      `SELECT * FROM ${schema}.invoice_payments 
       WHERE invoice_id = $1 AND tenant_id = $4
       ORDER BY payment_date DESC 
       LIMIT $2 OFFSET $3`,
      [invoiceId, limit, offset, tenantId]
    );

    // Get total count
    const countResult = await client.query(
      `SELECT COUNT(*) as total FROM ${schema}.invoice_payments WHERE invoice_id = $1 AND tenant_id = $2`,
      [invoiceId, tenantId]
    );

    return {
      payments: paymentsResult.rows,
      total: parseInt(countResult.rows[0].total),
      limit,
      offset,
    };
  } finally {
    client.release();
  }
};

module.exports = getInvoicePayments;
