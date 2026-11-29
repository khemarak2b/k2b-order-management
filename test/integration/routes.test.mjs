// A1.10: the real order, cart and invoice routes, access middleware and scoped queries against a real
// Postgres, with two tenants. Requests carry the identity header the handlers set from API Gateway's
// verified identity. Nothing here reaches the product or notification services.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startDb, requireHandler, createTenant, insertUser, insertAdmin, insertVariant, identity } from "./helpers.mjs";

const express = requireHandler("express");
const { jsonNotFound, jsonErrors } = requireHandler("/opt/nodejs/utils/access");

let db;
let server;
let baseUrl;
before(async () => {
  db = await startDb();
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
    server.closeAllConnections(); // fetch keeps connections alive
    await new Promise((resolve) => server.close(resolve));
  }
  await db?.stop();
});

const one = async (sql, params) => (await db.query(sql, params)).rows[0];

/** An order with one line, and an issued invoice for it, written straight to the tenant's tables. */
async function orderWithInvoice(tenantId, user, status = "sent") {
  const { product, variant } = await insertVariant(db, tenantId);
  const order = await one(
    `INSERT INTO dev.orders (tenant_id, user_id, order_number, status, subtotal, total_amount, currency_code)
     VALUES ($1, $2, $3, 'pending', 20, 20, 'AUD') RETURNING *`,
    [tenantId, String(user.id), `ORD-${variant.id}`],
  );
  await db.query(
    `INSERT INTO dev.order_items (tenant_id, order_id, product_id, variant_id, product_name, price, quantity, line_total)
     VALUES ($1, $2, $3, $4, $5, 20, 1, 20)`,
    [tenantId, order.id, product.id, variant.id, product.name],
  );
  await db.query(
    `INSERT INTO dev.payments (tenant_id, order_id, amount, payment_method, status) VALUES ($1, $2, 20, 'invoice', 'pending')`,
    [tenantId, order.id],
  );
  const invoice = await one(
    `INSERT INTO dev.invoices (tenant_id, invoice_number, order_id, user_id, invoice_date, due_date, subtotal,
       gst_amount, total_amount, amount_due, status, payment_status, company_details)
     VALUES ($1, $2, $3, $4, CURRENT_DATE, CURRENT_DATE + 30, 18.18, 1.82, 20, 20, $5, 'unpaid', '{}') RETURNING *`,
    [tenantId, `INV-${order.order_number}`, order.id, String(user.id), status],
  );
  return { order, invoice };
}

let t;
beforeEach(async () => {
  await db.reset();
  const a = await createTenant(db, "A");
  const b = await createTenant(db, "B");
  const customer = await insertUser(db, a);
  const neighbour = await insertUser(db, a);
  const stranger = await insertUser(db, b);
  t = {
    a,
    b,
    customer,
    neighbour,
    stranger,
    admin: await insertAdmin(db, a, { role: "SUPER_ADMIN" }),
    staff: await insertAdmin(db, a, { role: "ADMIN" }),
    otherAdmin: await insertAdmin(db, b, { role: "SUPER_ADMIN" }),
    platform: await insertAdmin(db, null, { role: "SUPER_ADMIN", platform: true }),
    mine: await orderWithInvoice(a, customer),
    neighbours: await orderWithInvoice(a, neighbour),
    theirs: await orderWithInvoice(b, stranger),
  };
});

const call = async (method, url, who, body) => {
  const headers = { "content-type": "application/json", ...(who ? identity(who.pool, who.sub) : {}) };
  const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
};
const as = (user) => ({ pool: "customer", sub: user.cognito_sub });
const asAdmin = (admin) => ({ pool: "admin", sub: admin.cognito_sub });

test("a customer sees their own orders, and not a neighbour's or another tenant's", async () => {
  const me = as(t.customer);
  const list = await call("GET", `/orders/user/${t.customer.id}`, me);
  assert.equal(list.status, 200);
  assert.deepEqual(
    (list.body.data ?? list.body).map((o) => o.id),
    [t.mine.order.id],
  );
  assert.equal((await call("GET", `/orders/${t.mine.order.id}`, me)).status, 200);
  assert.equal((await call("GET", `/orders/${t.neighbours.order.id}`, me)).status, 404);
  assert.equal((await call("GET", `/orders/${t.theirs.order.id}`, me)).status, 404);
  assert.equal((await call("GET", `/orders/${t.theirs.order.id}/payments`, me)).status, 404);
  assert.equal((await call("GET", `/orders/user/${t.neighbour.id}`, me)).status, 403);
});

test("a customer can't use the Admin App's order routes, nor an admin the customer's", async () => {
  assert.equal((await call("GET", "/admin-orders", as(t.customer))).status, 403);
  assert.equal((await call("GET", `/orders/${t.mine.order.id}`, asAdmin(t.admin))).status, 403);
  assert.equal((await call("GET", `/orders/${t.mine.order.id}`)).status, 401);
});

test("an admin sees every order in their tenant, and none in another", async () => {
  for (const who of [t.admin, t.staff]) {
    const list = await call("GET", "/admin-orders", asAdmin(who));
    assert.equal(list.status, 200);
    const ids = JSON.stringify(list.body);
    assert.ok(ids.includes(t.mine.order.order_number) && ids.includes(t.neighbours.order.order_number));
    assert.ok(!ids.includes(t.theirs.order.order_number));
    assert.equal((await call("GET", `/admin-orders/${t.mine.order.id}`, asAdmin(who))).status, 200);
    assert.equal((await call("GET", `/admin-orders/${t.theirs.order.id}`, asAdmin(who))).status, 404);
  }
  const other = await call("GET", `/admin-orders/${t.mine.order.id}`, asAdmin(t.otherAdmin));
  assert.equal(other.status, 404);
});

test("a platform admin is refused order data (Q2)", async () => {
  assert.equal((await call("GET", "/admin-orders", asAdmin(t.platform))).status, 403);
  assert.equal((await call("GET", "/admin-invoices", asAdmin(t.platform))).status, 403);
});

test("an admin can't change or delete another tenant's order", async () => {
  const me = asAdmin(t.admin);
  assert.equal((await call("PUT", `/admin-orders/${t.theirs.order.id}`, me, { status: "cancelled" })).status, 404);
  assert.equal((await call("DELETE", `/admin-orders/${t.theirs.order.id}`, me)).status, 404);
  const kept = await one("SELECT status FROM dev.orders WHERE id = $1", [t.theirs.order.id]);
  assert.equal(kept.status, "pending");
});

test("an admin deletes an order of their own tenant", async () => {
  const res = await call("DELETE", `/admin-orders/${t.neighbours.order.id}`, asAdmin(t.admin));
  assert.ok(res.status < 300, JSON.stringify(res.body));
  assert.equal(await one("SELECT id FROM dev.orders WHERE id = $1", [t.neighbours.order.id]), undefined);
});

test("a customer's cart is their own", async () => {
  const me = as(t.customer);
  assert.equal((await call("GET", `/cart/${t.neighbour.id}`, me)).status, 403);
  assert.equal((await call("GET", `/cart/${t.customer.id}`, asAdmin(t.admin))).status, 403);
  const { product, variant } = await insertVariant(db, t.b);
  const foreign = await call("POST", `/cart/${t.customer.id}/items`, me, {
    product_id: product.id,
    variant_id: variant.id,
    product_name: product.name,
    price: "1",
    quantity: 1,
  });
  assert.equal(foreign.status, 400);
});

test("a customer sees their own issued invoices only", async () => {
  const me = as(t.customer);
  const list = await call("GET", `/invoices/user/${t.customer.id}`, me);
  assert.equal(list.status, 200);
  assert.ok(JSON.stringify(list.body).includes(t.mine.invoice.invoice_number));
  assert.equal((await call("GET", `/invoices/${t.mine.invoice.id}`, me)).status, 200);
  assert.ok([403, 404].includes((await call("GET", `/invoices/${t.neighbours.invoice.id}`, me)).status));
  assert.equal((await call("GET", `/invoices/${t.theirs.invoice.id}`, me)).status, 404);
  assert.equal((await call("GET", `/invoices/order/${t.theirs.order.id}`, me)).status, 404);
  assert.equal((await call("GET", `/invoices/user/${t.neighbour.id}`, me)).status, 403);
});

test("a draft invoice is hidden from the customer", async () => {
  const { invoice } = await orderWithInvoice(t.a, t.customer, "draft");
  assert.equal((await call("GET", `/invoices/${invoice.id}`, as(t.customer))).status, 404);
  assert.equal((await call("GET", `/admin-invoices/${invoice.id}`, asAdmin(t.admin))).status, 200);
});

test("admins see and pay their tenant's invoices only", async () => {
  const me = asAdmin(t.admin);
  const list = await call("GET", "/admin-invoices", me);
  assert.equal(list.status, 200);
  const body = JSON.stringify(list.body);
  assert.ok(body.includes(t.mine.invoice.invoice_number) && !body.includes(t.theirs.invoice.invoice_number));
  assert.equal((await call("GET", `/admin-invoices/${t.theirs.invoice.id}`, me)).status, 404);
  assert.equal((await call("GET", `/admin-invoices/${t.theirs.invoice.id}/payments`, me)).status, 404);
  assert.ok([404, 500].includes((await call("POST", `/admin-invoices/${t.theirs.invoice.id}/payments`, me, { amount: 20 })).status));
  assert.equal((await one("SELECT count(*)::int AS n FROM dev.invoice_payments")).n, 0);
  assert.equal((await call("PUT", `/admin-invoices/${t.theirs.invoice.id}/status`, me, { status: "cancelled" })).status, 404);
  assert.equal((await call("DELETE", `/admin-invoices/${t.theirs.invoice.id}`, me)).status, 404);
  const untouched = await one("SELECT status, deleted_at FROM dev.invoices WHERE id = $1", [t.theirs.invoice.id]);
  assert.deepEqual(untouched, { status: "sent", deleted_at: null });
});