// A1.10: only an order of the admin's tenant. Its items, payments, fulfilments and invoices go with it
// (ON DELETE CASCADE). Before A1.10 this deleted from the wrong tables and always failed.
const deleteOrder = async (pool, id, tenantId) => {
  const client = await pool.connect();
  const schema = process.env.ENVIRONMENT;

  try {
    const result = await client.query(`DELETE FROM ${schema}.orders WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return result.rowCount > 0;
  } finally {
    client.release();
  }
};

module.exports = deleteOrder;