// A1.16 (SEC-03): every order, cart and invoice route that names a record, tried by every actor of the isolation
// world against every record: two tenants, each with head office, two distributors and three wholesalers, a user
// in every organisation role, HO admin and staff, and a platform admin. A case is allowed only when the actor
// signs in through the route's app and may reach the record (reach() in @k2b/db-migrations/testing). Every
// other case must be refused, and refused writes must leave every table unchanged.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { buildIsolationWorld, isolationCases, fingerprint } from "@k2b/db-migrations/testing";
import { startDb, requireHandler, identity } from "./helpers.mjs";

const express = requireHandler("express");
const { jsonNotFound, jsonErrors } = requireHandler("/opt/nodejs/utils/access");

let db;
let world;
let server;
let baseUrl;
before(async () => {
  db = await startDb();
  world = await buildIsolationWorld(db);
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.pool = db.pool;
    next();
  });
  app.use("/orders", requireHandler("./ordersHandler/src/routes/orders"));
  app.use("/admin-orders", requireHandler("./adminOrdersHandler/src/routes/adminOrders"));
  app.use("/cart", requireHandler("./cartHandler/src/routes/cart"));
  app.use("/invoices", requireHandler("./invoiceHandler/src/routes/userInvoices"));
  app.use("/admin-invoices", requireHandler("./invoiceHandler/src/routes/adminInvoices"));
  app.use(jsonNotFound);
  app.use(jsonErrors);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await db?.stop();
});

const ownerOf = (record) => world.actor(record.owner);
const order = (r) => ownerOf(r).records.order;
const tenantOf = (r) => world.tenants[r.tenant];

// Reads are tried for every case. `noAllowedCheck` routes need S3 or Puppeteer, which the tests don't have,
// so only their refusals are checked.
const READS = [
  { name: "GET /orders/user/:id", pool: "customer", kind: "user", request: (r) => ({ url: `/orders/user/${r.id}` }) },
  { name: "GET /orders/:id", pool: "customer", kind: "order", request: (r) => ({ url: `/orders/${r.id}` }) },
  { name: "GET /orders/number/:n", pool: "customer", kind: "order", request: (r) => ({ url: `/orders/number/${r.number}` }) },
  { name: "GET /orders/:id/payments", pool: "customer", kind: "order", request: (r) => ({ url: `/orders/${r.id}/payments` }) },
  { name: "GET /cart/:userId", pool: "customer", kind: "user", request: (r) => ({ url: `/cart/${r.id}` }) },
  { name: "GET /invoices/user/:id", pool: "customer", kind: "user", request: (r) => ({ url: `/invoices/user/${r.id}` }) },
  { name: "GET /invoices/:id", pool: "customer", kind: "invoice", request: (r) => ({ url: `/invoices/${r.id}` }) },
  // Keyed by order, but returns the invoice, so the record is the invoice (own only).
  { name: "GET /invoices/order/:id", pool: "customer", kind: "invoice",
    request: (r) => ({ url: `/invoices/order/${order(r).id}` }) },
  { name: "GET /invoices/:id/pdf-download-url", pool: "customer", kind: "invoice", noAllowedCheck: true,
    request: (r) => ({ url: `/invoices/${r.id}/pdf-download-url` }) },
  { name: "GET /admin-orders/:id", pool: "admin", kind: "order", request: (r) => ({ url: `/admin-orders/${r.id}` }) },
  { name: "GET /admin-orders/order-number/:n", pool: "admin", kind: "order",
    request: (r) => ({ url: `/admin-orders/order-number/${r.number}` }) },
  { name: "GET /admin-orders/:id/payments", pool: "admin", kind: "order",
    request: (r) => ({ url: `/admin-orders/${r.id}/payments` }) },
  { name: "GET /admin-invoices/:id", pool: "admin", kind: "invoice", request: (r) => ({ url: `/admin-invoices/${r.id}` }) },
  { name: "GET /admin-invoices/order/:id", pool: "admin", kind: "order",
    request: (r) => ({ url: `/admin-invoices/order/${r.id}` }) },
  { name: "GET /admin-invoices/:id/payments", pool: "admin", kind: "invoice",
    request: (r) => ({ url: `/admin-invoices/${r.id}/payments` }) },
  { name: "GET /admin-invoices/:id/pdf-download-url", pool: "admin", kind: "invoice", noAllowedCheck: true,
    request: (r) => ({ url: `/admin-invoices/${r.id}/pdf-download-url` }) },
];

// Writes are tried only where refused; allowed writes are covered by routes.test.mjs.
const WRITES = [
  { name: "POST /orders", pool: "customer", kind: "user", request: (r) => ({ method: "POST", url: "/orders",
    body: { userId: r.id, items: [{ variant_id: tenantOf(r).product.variantId, quantity: 1 }] } }) },
  { name: "PUT /orders/:id (cancel)", pool: "customer", kind: "order",
    request: (r) => ({ method: "PUT", url: `/orders/${r.id}`, body: { status: "cancelled" } }) },
  { name: "POST /orders/:id/payments", pool: "customer", kind: "order",
    request: (r) => ({ method: "POST", url: `/orders/${r.id}/payments`, body: { amount: 20, payment_method: "card" } }) },
  { name: "POST /cart", pool: "customer", kind: "user", request: (r) => ({ method: "POST", url: "/cart", body: { userId: r.id } }) },
  { name: "POST /cart/:userId/items", pool: "customer", kind: "user", request: (r) => ({ method: "POST",
    url: `/cart/${r.id}/items`, body: { product_id: tenantOf(r).product.id, variant_id: tenantOf(r).product.variantId,
      product_name: "x", price: "1", quantity: 1 } }) },
  { name: "PUT /cart/:userId/items/:id", pool: "customer", kind: "cartItem",
    request: (r) => ({ method: "PUT", url: `/cart/${ownerOf(r).id}/items/${r.id}`, body: { quantity: 9 } }) },
  { name: "DELETE /cart/:userId/items/:id", pool: "customer", kind: "cartItem",
    request: (r) => ({ method: "DELETE", url: `/cart/${ownerOf(r).id}/items/${r.id}` }) },
  { name: "DELETE /cart/:userId", pool: "customer", kind: "user", request: (r) => ({ method: "DELETE", url: `/cart/${r.id}` }) },
  { name: "POST /admin-orders", pool: "admin", kind: "user", request: (r) => ({ method: "POST", url: "/admin-orders",
    body: { userId: r.id, items: [{ variant_id: tenantOf(r).product.variantId, quantity: 1 }] } }) },
  { name: "PUT /admin-orders/:id", pool: "admin", kind: "order",
    request: (r) => ({ method: "PUT", url: `/admin-orders/${r.id}`, body: { status: "cancelled" } }) },
  { name: "PUT /admin-orders/:id/fulfill", pool: "admin", kind: "order",
    request: (r) => ({ method: "PUT", url: `/admin-orders/${r.id}/fulfill`, body: {} }) },
  { name: "DELETE /admin-orders/:id", pool: "admin", kind: "order",
    request: (r) => ({ method: "DELETE", url: `/admin-orders/${r.id}` }) },
  { name: "POST /admin-orders/:id/payments", pool: "admin", kind: "order",
    request: (r) => ({ method: "POST", url: `/admin-orders/${r.id}/payments`, body: { amount: 20 } }) },
  { name: "POST /admin-invoices/order/:id/generate", pool: "admin", kind: "order",
    request: (r) => ({ method: "POST", url: `/admin-invoices/order/${r.id}/generate`, body: {} }) },
  { name: "PUT /admin-invoices/:id", pool: "admin", kind: "invoice",
    request: (r) => ({ method: "PUT", url: `/admin-invoices/${r.id}`, body: { notes: "x" } }) },
  { name: "PUT /admin-invoices/:id/status", pool: "admin", kind: "invoice",
    request: (r) => ({ method: "PUT", url: `/admin-invoices/${r.id}/status`, body: { status: "cancelled" } }) },
  { name: "POST /admin-invoices/:id/payments", pool: "admin", kind: "invoice",
    request: (r) => ({ method: "POST", url: `/admin-invoices/${r.id}/payments`, body: { amount: 20 } }) },
  { name: "DELETE /admin-invoices/:id", pool: "admin", kind: "invoice",
    request: (r) => ({ method: "DELETE", url: `/admin-invoices/${r.id}` }) },
];

async function call(actor, { method = "GET", url, body }) {
  const headers = { "content-type": "application/json", ...identity(actor.pool, actor.sub) };
  const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, text: await res.text() };
}

/** Another tenant's or another user's order or invoice number must not appear in a response. */
function leaked(actor, text) {
  return world.records
    .filter((r) => (r.kind === "order" || r.kind === "invoice") && r.tenant !== actor.tenant)
    .map((r) => r.number)
    .filter((n) => text.includes(n));
}

test("reads: each actor gets exactly the records it may reach", async () => {
  const failures = [];
  for (const c of isolationCases(world, READS)) {
    const res = await call(c.actor, c.probe.request(c.record));
    if (c.allowed) {
      if (!c.probe.noAllowedCheck && res.status !== 200) failures.push(`${c.label}: expected 200, got ${res.status}`);
    } else if (![401, 403, 404].includes(res.status)) {
      failures.push(`${c.label}: expected a refusal, got ${res.status} ${res.text.slice(0, 120)}`);
    }
    const leaks = leaked(c.actor, res.text);
    if (leaks.length) failures.push(`${c.label}: leaked ${leaks.join(", ")}`);
  }
  assert.deepEqual(failures, []);
});

test("lists: no actor's list holds another tenant's or another user's records", async () => {
  const failures = [];
  for (const actor of world.actors) {
    const lists =
      actor.pool === "admin"
        ? ["/admin-orders", "/admin-invoices"]
        : [`/orders/user/${actor.id}`, `/invoices/user/${actor.id}`];
    for (const url of lists) {
      const res = await call(actor, { url });
      const foreign = world.records
        .filter((r) => (r.kind === "order" || r.kind === "invoice") && r.tenant === actor.tenant)
        .filter((r) => actor.kind === "CUSTOMER" && r.owner !== actor.key)
        .map((r) => r.number)
        .filter((n) => res.text.includes(n));
      const leaks = [...leaked(actor, res.text), ...foreign];
      if (leaks.length) failures.push(`${actor.key} ${url}: ${leaks.join(", ")}`);
      if (actor.kind !== "PLATFORM" && res.status !== 200) failures.push(`${actor.key} ${url}: ${res.status}`);
      if (actor.kind === "PLATFORM" && res.status !== 403) failures.push(`${actor.key} ${url}: ${res.status}, expected 403`);
    }
  }
  assert.deepEqual(failures, []);
});

test("writes: every refused write is refused and changes nothing", async () => {
  const beforeRows = await fingerprint(db);
  const failures = [];
  let tried = 0;
  for (const c of isolationCases(world, WRITES)) {
    if (c.allowed) continue;
    tried++;
    const res = await call(c.actor, c.probe.request(c.record));
    // 400 is a refusal too: an admin's order for another tenant's customer fails validation (A1.10).
    if (![400, 401, 403, 404].includes(res.status)) {
      failures.push(`${c.label}: expected a refusal, got ${res.status} ${res.text.slice(0, 120)}`);
    }
  }
  assert.deepEqual(failures, []);
  const afterRows = await fingerprint(db);
  const changed = Object.keys(beforeRows).filter((t) => beforeRows[t] !== afterRows[t]);
  assert.deepEqual(changed, [], `tables changed by refused writes (${tried} tried)`);
});
