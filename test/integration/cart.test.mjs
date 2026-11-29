import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startDb, requireHandler, createTenant, insertUser, insertVariant } from "./helpers.mjs";

// The cart handler's own DB code (A1.10: every cart is the caller's, in the caller's tenant).
const getCart = requireHandler("./cartHandler/src/db/cart/read/getCart");
const deleteCart = requireHandler("./cartHandler/src/db/cart/delete/deleteCart");
const addCartItem = requireHandler("./cartHandler/src/db/cart/create/addCartItem");

let db;
let tenant;
let otherTenant;
before(async () => {
  db = await startDb();
});
after(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
  tenant = await createTenant(db, "KHEMARA");
  otherTenant = await createTenant(db, "OTHER");
});

async function cartWithItems(user, variants) {
  for (const { product, variant } of variants) {
    await addCartItem(
      db.pool,
      String(user.id),
      { product_id: product.id, variant_id: variant.id, product_name: product.name, price: variant.price, quantity: 2 },
      user.tenant_id,
    );
  }
  return getCart(db.pool, String(user.id), user.tenant_id);
}

test("getCart returns the user's cart with its items", async () => {
  const user = await insertUser(db, tenant);
  const other = await insertUser(db, tenant);
  const cart = await cartWithItems(user, [await insertVariant(db, tenant), await insertVariant(db, tenant)]);
  await cartWithItems(other, [await insertVariant(db, tenant)]);

  const result = await getCart(db.pool, String(user.id), tenant);
  assert.equal(result.id, cart.id);
  assert.equal(result.tenant_id, tenant);
  assert.equal(result.items.length, 2);
  assert.ok(result.items.every((i) => i.cart_id === cart.id));
  const stored = await db.query("SELECT DISTINCT tenant_id FROM dev.cart_items WHERE cart_id = $1", [cart.id]);
  assert.deepEqual(stored.rows, [{ tenant_id: tenant }]);
  assert.equal(await getCart(db.pool, "424242", tenant), null);
});

test("a cart is not visible from another tenant", async () => {
  const user = await insertUser(db, tenant);
  await cartWithItems(user, [await insertVariant(db, tenant)]);
  assert.equal(await getCart(db.pool, String(user.id), otherTenant), null);
  assert.equal(await deleteCart(db.pool, String(user.id), otherTenant), false);
  assert.ok(await getCart(db.pool, String(user.id), tenant));
});

test("another tenant's product can't go in a cart", async () => {
  const user = await insertUser(db, tenant);
  const { product, variant } = await insertVariant(db, otherTenant);
  await assert.rejects(
    addCartItem(db.pool, String(user.id), { product_id: product.id, variant_id: variant.id, product_name: product.name, price: "1", quantity: 1 }, tenant),
    (err) => err.status === 400 || err.statusCode === 400,
  );
  assert.equal((await db.query("SELECT count(*)::int AS n FROM dev.cart_items")).rows[0].n, 0);
});

test("deleteCart removes the cart and its items, and only that user's", async () => {
  const user = await insertUser(db, tenant);
  const other = await insertUser(db, tenant);
  await cartWithItems(user, [await insertVariant(db, tenant)]);
  const otherCart = await cartWithItems(other, [await insertVariant(db, tenant)]);

  assert.equal(await deleteCart(db.pool, String(user.id), tenant), true);
  assert.equal(await getCart(db.pool, String(user.id), tenant), null);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM dev.cart_items")).rows[0].n, 1);
  assert.equal((await getCart(db.pool, String(other.id), tenant)).id, otherCart.id);
  assert.equal(await deleteCart(db.pool, String(user.id), tenant), false);
});