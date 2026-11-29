// A1.10: always limited to `tenantId`. (It also selected customer_name and customer_email, which the
// invoices table has never had, so the admin list was always a 500.)
const getInvoices = async (pool, filters = {}, tenantId) => {
  if (!tenantId) throw new Error("getInvoices needs the tenant");
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const { status, payment_status, user_id, limit = 100, offset = 0 } = filters;

    let query = `
      SELECT 
        id, invoice_number, order_id, user_id, invoice_date, due_date,
        subtotal, gst_amount, discount_amount, total_amount,
        amount_paid, amount_due, currency_code, status, payment_status,
        created_at, updated_at
      FROM ${schema}.invoices
      WHERE deleted_at IS NULL AND tenant_id = $1
    `;

    const params = [tenantId];
    let paramCount = 1;

    if (user_id) {
      paramCount++;
      query += ` AND user_id = $${paramCount}`;
      params.push(user_id);
    }

    if (status) {
      paramCount++;
      query += ` AND status = $${paramCount}`;
      params.push(status);
    }

    if (payment_status) {
      paramCount++;
      query += ` AND payment_status = $${paramCount}`;
      params.push(payment_status);
    }

    query += ` ORDER BY invoice_date DESC LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}`;
    params.push(limit, offset);

    const result = await client.query(query, params);

    return result.rows;
  } finally {
    client.release();
  }
};

module.exports = getInvoices;
