// P3.11: Customer App checkout and the cart charge the buyer's own prices, through the price resolver, exactly as the
// catalogue shows them (BR-10, D-23). The handlers' database code against a real Postgres.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startDb, requireHandler, createTenant, insertUser, insertAdmin, insertVariant } from "./helpers.mjs";

const createOrder = requireHandler("./ordersHandler/src/db/orders/create/createOrder");
const { priceCart } = requireHandler("./cartHandler/src/cartPricing");

let db;
before(async () => {
  db = await startDb();
});
after(async () => {
  await db?.stop();
});

const one = async (sql, params) => (await db.query(sql, params)).rows[0];

let t;
beforeEach(async () => {
  await db.reset();
  const tenant = await createTenant(db, "A");
  const admin = await insertAdmin(db, tenant, { role: "SUPER_ADMIN" });
  const org = async (type, name) =>
    (
      await one(`INSERT INTO dev.organisations (tenant_id, type, name, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id`, [
        tenant,
        type,
        name,
      ])
    ).id;
  const ho = await org("HO", "HO");
  const cafe = await org("WHOLESALER", "Cafe");
  const lonely = await org("WHOLESALER", "Nobody sells to me");

  const curry = await insertVariant(db, tenant, { price: "3.99" });
  const pepper = await insertVariant(db, tenant, { price: "29.99" });
  const sauce = await insertVariant(db, tenant, { price: "2.00" });

  const profile = await one(
    `INSERT INTO dev.pricing_profiles (tenant_id, name, created_by_admin_id) VALUES ($1, 'Cafe', $2) RETURNING id`,
    [tenant, admin.id],
  );
  const v = await one(
    `INSERT INTO dev.price_profile_versions (tenant_id, profile_id, version_number, status, effective_from, published_at,
       default_adjustment_type, default_adjustment_value)
     VALUES ($1, $2, 1, 'PUBLISHED', now() - interval '1 day', now(), 'PERCENT', 5) RETURNING id`,
    [tenant, profile.id],
  );
  const line = await one(
    `INSERT INTO dev.price_profile_lines (tenant_id, version_id, variant_id, price_type, value, moq)
     VALUES ($1, $2, $3, 'PERCENT', -10, 2) RETURNING id`,
    [tenant, v.id, curry.variant.id],
  );
  await db.query(
    `INSERT INTO dev.price_profile_breaks (tenant_id, line_id, min_qty, price_type, value) VALUES ($1, $2, 10, 'FIXED', 3.00)`,
    [tenant, line.id],
  );
  await db.query(
    `INSERT INTO dev.price_profile_lines (tenant_id, version_id, variant_id, price_type, value) VALUES ($1, $2, $3, 'AMOUNT', -5)`,
    [tenant, v.id, sauce.variant.id],
  );
  await db.query(
    `INSERT INTO dev.trading_relationships (tenant_id, seller_org_id, seller_type, buyer_org_id, buyer_type,
       price_profile_id, effective_from)
     VALUES ($1, $2, 'HO', $3, 'WHOLESALER', $4, now() - interval '2 days')`,
    [tenant, ho, cafe, profile.id],
  );

  t = { tenant, cafe, lonely, profile: profile.id, curry, pepper, sauce, user: await insertUser(db, tenant) };
});

const order = (buyerOrgId, items) =>
  createOrder(
    db.pool,
    {
      user_id: String(t.user.id),
      order_number: `ORD-${Math.random().toString(36).slice(2, 10)}`,
      status: "pending",
      currency_code: "AUD",
      order_items: items.map(([v, quantity, extra = {}]) => ({
        variant_id: v.variant.id,
        quantity,
        price: 0.01, // ignored: the server prices every item
        product_name: "Item",
        ...extra,
      })),
    },
    t.tenant,
    buyerOrgId,
  );

test("checkout charges the buyer's profile: lines, the default rule and breaks on the total quantity", async () => {
  const { order: o, items } = await order(t.cafe, [
    [t.curry, 1],
    [t.pepper, 1],
  ]);
  // The P3.9 smoke test on dev: 3.99 − 10% = 3.59, 29.99 + 5% = 31.49.
  assert.deepEqual(
    items.map((i) => [Number(i.price), Number(i.line_total)]),
    [
      [3.59, 3.59],
      [31.49, 31.49],
    ],
  );
  assert.equal(Number(o.subtotal), 35.08);
  assert.equal(Number(o.total_amount), 35.08);
  assert.equal(o.pricing_profile_id, t.profile);

  // 4 + 6 of the same variant in two lines reach the 10+ break together, as the cart shows.
  const bulk = await order(t.cafe, [
    [t.curry, 4],
    [t.curry, 6],
  ]);
  assert.deepEqual(
    bulk.items.map((i) => Number(i.price)),
    [3, 3],
  );
  assert.equal(Number(bulk.order.subtotal), 30);
});

test("an item the buyer can't buy is refused, and nothing is saved", async () => {
  for (const [who, variant] of [
    [t.cafe, t.sauce], // priced below zero
    [t.lonely, t.pepper], // no profile, missing prices hidden
    [null, t.pepper], // a customer from before organisations
  ]) {
    await assert.rejects(order(who, [[t.curry, 1], [variant, 1]]), (e) => e.statusCode === 400);
  }
  assert.equal((await one(`SELECT count(*)::int AS n FROM dev.orders`)).n, 0);
});

test("with base prices for missing ones, a buyer with no profile pays the base price (D-23, D-24)", async () => {
  await db.query(`INSERT INTO dev.tenant_settings (tenant_id, missing_price_behaviour) VALUES ($1, 'BASE_PRICE')`, [t.tenant]);
  const { order: o } = await order(t.lonely, [[t.pepper, 2]]);
  assert.equal(Number(o.subtotal), 59.98);
  assert.equal(o.pricing_profile_id, null);
});

test("the cart shows what checkout will charge, whatever price was stored with each item", async () => {
  const cart = {
    id: "c1",
    items: [
      { id: 1, variant_id: t.curry.variant.id, quantity: 4, price: "3.99" },
      { id: 2, variant_id: t.curry.variant.id, quantity: 6, price: "3.99" },
      { id: 3, variant_id: t.pepper.variant.id, quantity: 1, price: "29.99" },
      { id: 4, variant_id: t.sauce.variant.id, quantity: 1, price: "2.00" },
    ],
  };
  const priced = await priceCart(db.pool, cart, { tenantId: t.tenant, buyerOrgId: t.cafe });
  assert.deepEqual(
    priced.items.map((i) => [i.id, i.price, i.available]),
    [
      [1, "3.00", true],
      [2, "3.00", true],
      [3, "31.49", true],
      [4, null, false],
    ],
  );
  const curry = priced.items[0].buyer_price;
  assert.equal(curry.moq, 2);
  assert.equal(curry.break_min_qty, 10);
  assert.deepEqual(curry.breaks, [{ min_qty: 10, price: "3.00", cents: 300 }]);

  // Checkout for the available items charges the same.
  const { order: o } = await order(t.cafe, [
    [t.curry, 4],
    [t.curry, 6],
    [t.pepper, 1],
  ]);
  const cartTotal = priced.items.filter((i) => i.available).reduce((s, i) => s + Number(i.price) * i.quantity, 0);
  assert.equal(Number(o.subtotal), Math.round(cartTotal * 100) / 100);

  assert.deepEqual(await priceCart(db.pool, { id: "c2", items: [] }, { tenantId: t.tenant, buyerOrgId: t.cafe }), {
    id: "c2",
    items: [],
  });
});
