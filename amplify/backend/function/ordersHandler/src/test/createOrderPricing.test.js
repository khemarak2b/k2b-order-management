const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

// In Lambda these resolve through the layer, so point them at its source here.
const layerRoot = path.resolve(__dirname, "../../../k2bordermanagementlayer/lib/nodejs");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("/opt/nodejs/")) {
    return originalResolve.call(this, path.join(layerRoot, request.slice("/opt/nodejs/".length)), ...rest);
  }
  return originalResolve.call(this, request, ...rest);
};

// P3.11: prices come from the resolver in @k2b/platform-lib (tested there, and end to end in
// test/integration/buyerCheckout against a real Postgres). Here it is replaced, to check what createOrder asks it
// and how it uses the answer.
const realPricing = require("/opt/nodejs/utils/pricing");
let calls = [];
let buyer = { profileId: "p1", versionId: "v1", missing: "HIDE" };
const PRICES = {
  11: { available: true, price: "12.50", cents: 1250 },
  12: { available: true, price: "3.10", cents: 310 },
  13: { available: false, reason: "NO_PRICE" },
  404: { available: false, reason: realPricing.PRICE_UNAVAILABLE_REASONS.NOT_FOUND },
};
require.cache[require.resolve("/opt/nodejs/utils/pricing")].exports = {
  ...realPricing,
  loadBuyerPricing: async (db, args) => {
    calls.push(["buyer", args]);
    return buyer;
  },
  resolveProfilePrices: async (db, args) => {
    calls.push(["prices", args]);
    return args.variantIds.map((variantId) => ({ variantId, ...PRICES[variantId] }));
  },
};

// Deployed Lambdas always set this (F0.6); the queries use it as the schema.
process.env.ENVIRONMENT = "dev";
const createOrder = require("../db/orders/create/createOrder");

// A1.10: orders are created in the caller's tenant.
const TENANT = "11111111-1111-1111-1111-111111111111";
const ORG = "22222222-2222-2222-2222-222222222222";
const create = (pool, data) => createOrder(pool, data, TENANT, ORG);

const fakePool = () => {
  const queries = [];
  const client = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.includes("FROM dev.product_variants")) {
        return { rows: params[0].filter((id) => id !== 404).map((id) => ({ id, product_id: id - 10 })) };
      }
      if (sql.includes("INSERT INTO dev.orders")) {
        const columns = sql.match(/orders \(([^)]+)\)/)[1].split(", ");
        return { rows: [{ id: 500, ...Object.fromEntries(columns.map((c, i) => [c, params[i]])) }] };
      }
      if (sql.includes("INSERT INTO dev.order_items")) {
        return { rows: [{ inserted: true }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  return { pool: { connect: async () => client }, queries };
};

const baseOrder = {
  user_id: "10",
  order_number: "ORD-1",
  status: "pending",
  currency_code: "AUD",
  shipping_address: {},
  billing_address: {},
};

test.beforeEach(() => {
  calls = [];
  buyer = { profileId: "p1", versionId: "v1", missing: "HIDE" };
});

test("totals come from the buyer's resolved prices, not from the client", async () => {
  const { pool, queries } = fakePool();
  const result = await create(pool, {
    ...baseOrder,
    total_amount: 0.01,
    subtotal: 0.01,
    order_items: [
      { variant_id: 11, quantity: 2, price: 0.01, product_name: "Tea" },
      { variant_id: 12, quantity: 3, price: 0.01, product_name: "Cups" },
    ],
  });

  // 2 x 12.50 + 3 x 3.10
  assert.equal(result.order.subtotal, 34.3);
  assert.equal(result.order.total_amount, 34.3);
  assert.equal(result.order.tax_amount, 0);
  assert.equal(result.order.discount_amount, 0);
  assert.equal(result.order.pricing_profile_id, "p1");

  const itemInsert = queries.find((c) => c.sql.includes("INSERT INTO dev.order_items"));
  assert.ok(itemInsert.params.includes(12.5));
  assert.ok(!itemInsert.params.includes(0.01));
  assert.ok(queries.some((c) => c.sql === "COMMIT"));
});

test("asks the resolver for the buyer's organisation, with each variant's total quantity", async () => {
  const { pool } = fakePool();
  await create(pool, {
    ...baseOrder,
    order_items: [
      { variant_id: 11, quantity: 4 },
      { variant_id: 12, quantity: 1 },
      { variant_id: 11, quantity: 6 },
    ],
  });
  assert.deepEqual(calls[0], ["buyer", { schema: "dev", tenantId: TENANT, buyerOrgId: ORG }]);
  const [, args] = calls[1];
  assert.equal(args.profileId, "p1");
  assert.equal(args.missing, "HIDE");
  assert.equal(args.tenantId, TENANT);
  assert.deepEqual(args.quantities, { 11: 10, 12: 1 });
});

test("the product comes from the variant, not from the client", async () => {
  const { pool, queries } = fakePool();
  await create(pool, { ...baseOrder, order_items: [{ variant_id: 11, product_id: 999, quantity: 1 }] });
  const itemInsert = queries.find((c) => c.sql.includes("INSERT INTO dev.order_items"));
  assert.ok(itemInsert.params.includes(1));
  assert.ok(!itemInsert.params.includes(999));
});

test("unknown item fields cannot become SQL columns", async () => {
  const { pool, queries } = fakePool();
  await create(pool, {
    ...baseOrder,
    order_items: [{ variant_id: 11, quantity: 1, "line_total) VALUES (1); DROP TABLE x; --": 1 }],
  });
  const itemInsert = queries.find((c) => c.sql.includes("INSERT INTO dev.order_items"));
  assert.doesNotMatch(itemInsert.sql, /DROP/);
});

test("bad quantities, unknown variants and items the buyer can't buy are refused with a 400", async () => {
  for (const item of [
    { variant_id: 11, quantity: 0 },
    { variant_id: 11, quantity: -2 },
    { variant_id: 11, quantity: 1.5 },
    { variant_id: 404, quantity: 1 },
    { variant_id: 13, quantity: 1 },
  ]) {
    const { pool, queries } = fakePool();
    await assert.rejects(create(pool, { ...baseOrder, order_items: [item] }), (error) => error.statusCode === 400);
    assert.ok(!queries.some((c) => c.sql.includes("INSERT INTO dev.orders")));
  }
});

test("an order with no items is refused", async () => {
  const { pool } = fakePool();
  await assert.rejects(create(pool, { ...baseOrder, order_items: [] }), (error) => error.statusCode === 400);
});
