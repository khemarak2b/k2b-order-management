// P3.1: an admin-created order charges the pricing profile's current version: the published version in force now,
// never a draft or a version scheduled for later. createOrder's database code against a real Postgres.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startDb, requireHandler, createTenant, insertUser, insertAdmin, insertVariant } from "./helpers.mjs";

const createOrder = requireHandler("./adminOrdersHandler/src/db/orders/create/createOrder");

let db;
before(async () => {
  db = await startDb();
});
after(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
});

const one = async (sql, params) => (await db.query(sql, params)).rows[0];

async function version(tenantId, profileId, number, { status = "PUBLISHED", from = "2026-01-01", lines = [] } = {}) {
  const v = await one(
    `INSERT INTO dev.price_profile_versions (tenant_id, profile_id, version_number, status, effective_from, published_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [tenantId, profileId, number, status, status === "PUBLISHED" ? from : null, status === "PUBLISHED" ? from : null],
  );
  for (const [variantId, value, priceType = "FIXED"] of lines) {
    await db.query(
      `INSERT INTO dev.price_profile_lines (tenant_id, version_id, variant_id, price_type, value) VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, v.id, variantId, priceType, value],
    );
  }
}

const order = async (tenantId, user, variantId, profileId) => {
  const created = await createOrder(
    db.pool,
    {
      user_id: user.id,
      order_number: `ORD-${Math.random().toString(36).slice(2, 10)}`,
      status: "pending",
      currency_code: "AUD",
      pricing_profile_id: profileId,
      order_items: [{ variant_id: variantId, quantity: 2, product_name: "Tea" }],
    },
    tenantId,
  );
  const items = created.items ?? created.order_items ?? created.orderItems;
  return { subtotal: Number(created.subtotal ?? created.order?.subtotal), price: Number(items?.[0]?.price) };
};

test("the profile's current version prices the order; drafts and later versions don't", async () => {
  const t = await createTenant(db, "A");
  const admin = await insertAdmin(db, t, { role: "SUPER_ADMIN" });
  const user = await insertUser(db, t);
  const { variant } = await insertVariant(db, t, { price: "20.00" });
  const { variant: unpriced } = await insertVariant(db, t, { price: "30.00" });
  const profile = await one(
    `INSERT INTO dev.pricing_profiles (tenant_id, name, created_by_admin_id) VALUES ($1, 'Cafe', $2) RETURNING id`,
    [t, admin.id],
  );
  await version(t, profile.id, 1, { from: "2026-01-01", lines: [[variant.id, "11.00"]] });
  await version(t, profile.id, 2, { from: "2026-06-01", lines: [[variant.id, "10.95"]] });
  await version(t, profile.id, 3, { from: "2099-01-01", lines: [[variant.id, "1.00"]] });
  await version(t, profile.id, 4, { status: "DRAFT", lines: [[variant.id, "2.00"]] });

  assert.deepEqual(await order(t, user, variant.id, profile.id), { subtotal: 21.9, price: 10.95 });
  // A variant without a line on the profile is charged the catalogue price (D-24).
  assert.deepEqual(await order(t, user, unpriced.id, profile.id), { subtotal: 60, price: 30 });
  // No profile: the catalogue price.
  assert.deepEqual(await order(t, user, variant.id, null), { subtotal: 40, price: 20 });
});

test("a profile with no published version yet charges the catalogue price", async () => {
  const t = await createTenant(db, "B");
  const admin = await insertAdmin(db, t, { role: "SUPER_ADMIN" });
  const user = await insertUser(db, t);
  const { variant } = await insertVariant(db, t, { price: "20.00" });
  const profile = await one(
    `INSERT INTO dev.pricing_profiles (tenant_id, name, created_by_admin_id) VALUES ($1, 'New', $2) RETURNING id`,
    [t, admin.id],
  );
  await version(t, profile.id, 1, { status: "DRAFT", lines: [[variant.id, "5.00"]] });
  assert.deepEqual(await order(t, user, variant.id, profile.id), { subtotal: 40, price: 20 });
});
