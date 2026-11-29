// Integration-test stand-in for the layer's database/db.js: hands out the test database's pool, not RDS.
const state = { pool: null };
module.exports = {
  usePool: (pool) => {
    state.pool = pool;
  },
  getDbPool: async () => {
    if (!state.pool) throw new Error("test pool not set");
    return state.pool;
  },
};