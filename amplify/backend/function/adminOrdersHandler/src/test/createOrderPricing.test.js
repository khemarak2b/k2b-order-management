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

// P3.6: prices come from the resolver in @k2b/platform-lib (tested there and in test/integration/profilePricing
// against a real Postgres). Here it is replaced, to check what createOrder asks it and how it uses the answer.
const realPricing = require("/opt/nodejs/utils/pricing");
let calls = [];
let answer = () => [];
require.cache[require.resolve("/opt/nodejs/utils/pricing")].exports = {
  ...realPricing,
  resolveProfilePrices: async (db, args) => {
    calls.push(args);
    return answer(args);
  },
};

// Deployed Lambdas always set this (F0.6); the queries use it as the schema.
process.env.ENVIRONMENT = "dev";
const createOrder = require("../db/orders/create/createOrder");

function fakePool() {
  const queries = [];
  const client = {
    async query(sql, values = []) {
      queries.push({ sql: String(sql), values });
      if (/FROM .*\.users WHERE/.test(sql)) return { rows: [{ "?column?": 1 }] }; // the customer is the tenant's (A1.10)
      if (/FROM .*\.pricing_profiles WHERE/.test(sql)) return { rows: [{ "?column?": 1 }] };
      if (/FROM .*product_variants WHERE/.test(sql))
        return { rows: values[0].map((id) => ({ id, product_id: 1, title: "V" })) };
      if (/INSERT INTO .*\.orders/.test(sql)) return { rows: [{ id: 99 }] };
      if (/INSERT INTO .*order_items/.test(sql)) return { rows: [{ order_id: 99 }] };
      return { rows: [] };
    },
    release() {},
  };
  return { queries, pool: { connect: async () => client } };
}

const TENANT = "11111111-1111-1111-1111-111111111111";
const priced = (variantId, price) => ({ variantId, available: true, price, currencyCode: "AUD" });
const subtotalOf = (queries) => {
  const insert = queries.find((q) => /INSERT INTO .*\.orders/.test(q.sql));
  return insert.values[
    insert.sql
      .match(/\(([^)]*)\)/)[1]
      .split(", ")
      .indexOf("subtotal")
  ];
};

test.beforeEach(() => {
  calls = [];
});

test("asks the resolver for the chosen profile, with each variant's total quantity, base price when unpriced", async () => {
  answer = () => [priced(5, "3.25"), priced(6, "2.00")];
  const { pool, queries } = fakePool();
  await createOrder(
    pool,
    {
      user_id: 1,
      pricing_profile_id: "22222222-2222-2222-2222-222222222222",
      order_items: [
        { variant_id: 5, quantity: 2 },
        { variant_id: 6, quantity: 1 },
        { variant_id: 5, quantity: 3 },
      ],
    },
    TENANT,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    schema: "dev",
    tenantId: TENANT,
    profileId: "22222222-2222-2222-2222-222222222222",
    variantIds: [5, 6, 5],
    quantities: { 5: 5, 6: 1 },
    missing: "BASE_PRICE",
  });
  // 2 x 3.25 + 1 x 2.00 + 3 x 3.25
  assert.equal(subtotalOf(queries), 18.25);
});

test("without a profile the resolver is asked with none, so every line is the catalogue price", async () => {
  answer = () => [priced(5, "4.00")];
  const { pool, queries } = fakePool();
  await createOrder(pool, { user_id: 1, order_items: [{ variant_id: 5, quantity: 2 }] }, TENANT);
  assert.equal(calls[0].profileId, null);
  assert.equal(subtotalOf(queries), 8);
});

test("a variant the resolver can't find, or can't price, is refused with a 400", async () => {
  const order = { user_id: 1, order_items: [{ variant_id: 5, quantity: 1 }] };
  answer = () => [{ variantId: 5, available: false, reason: "NOT_FOUND" }];
  await assert.rejects(
    createOrder(fakePool().pool, order, TENANT),
    (e) => e.statusCode === 400 && /not found/.test(e.message),
  );
  answer = () => [{ variantId: 5, available: false, reason: "BELOW_ZERO" }];
  await assert.rejects(
    createOrder(fakePool().pool, order, TENANT),
    (e) => e.statusCode === 400 && /no valid price/.test(e.message),
  );
});

test("bad quantities are refused before any pricing", async () => {
  await assert.rejects(
    createOrder(fakePool().pool, { user_id: 1, order_items: [{ variant_id: 5, quantity: 0 }] }, TENANT),
    /Invalid quantity/,
  );
  assert.equal(calls.length, 0);
});
