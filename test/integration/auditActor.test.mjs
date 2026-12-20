// Audit records name a Customer App actor (cart and order events) by their name and email, looked up in their
// tenant when the record is written, so the Audit Logs page shows a person rather than a user id.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startDb, requireHandler, createTenant, insertUser } from "./helpers.mjs";

const { fillCustomerActor } = requireHandler("/opt/nodejs/utils/auditActor");

let db;
before(async () => {
  db = await startDb();
});
after(async () => {
  await db?.stop();
});

let tenant;
let otherTenant;
let user;
beforeEach(async () => {
  await db.reset();
  tenant = await createTenant(db);
  otherTenant = await createTenant(db);
  user = await insertUser(db, tenant, { email: "buyer@example.test" });
});

const customerEvent = (id) => ({
  eventType: "CART_CREATED",
  actor: { id: String(id), type: "CUSTOMER", email: "", name: "", roles: [] },
});

test("a customer actor gets their name and email", async () => {
  const event = await fillCustomerActor(customerEvent(user.id), { pool: db.pool, actor: { tenantId: tenant } });
  assert.equal(event.actor.name, `${user.first_name} ${user.last_name}`);
  assert.equal(event.actor.email, "buyer@example.test");
});

test("another tenant's user is not looked up", async () => {
  const event = await fillCustomerActor(customerEvent(user.id), { pool: db.pool, actor: { tenantId: otherTenant } });
  assert.equal(event.actor.name, "");
});
