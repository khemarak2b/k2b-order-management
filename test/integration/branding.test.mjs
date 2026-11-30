// A1.14: order emails carry the tenant's own branding.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startDb, requireHandler, createTenant, sentRequests } from "./helpers.mjs";

let db;
before(async () => {
  db = await startDb();
});
after(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
  sentRequests.length = 0;
});

const email = (tenantId) => ({ tenantId, to: "c@example.test", subject: "S", template: "order-received", data: { orderNumber: "1" } });

for (const handler of ["ordersHandler", "adminOrdersHandler"]) {
  const { sendNotification } = requireHandler(`./${handler}/src/utils/notificationService`);

  test(`${handler}: with a pool, the email carries that tenant's branding`, async () => {
    const a = await createTenant(db, "A");
    const b = await createTenant(db, "B");
    await db.query(`INSERT INTO dev.configurations (tenant_id, config_key, config_value) VALUES ($1, 'BRANDING', $2)`, [
      a,
      { displayName: "A Wholesale", emailSenderName: "A", legal: { name: "A Pty Ltd" } },
    ]);

    await sendNotification(email(a), { pool: db.pool });
    await sendNotification(email(b), { pool: db.pool });
    const [sentA, sentB] = sentRequests.map((r) => r.body);
    assert.equal(sentA.data.orderNumber, "1");
    assert.deepEqual([sentA.data.brand.displayName, sentA.data.brand.teamSignOff, sentA.data.brand.legal.name], [
      "A Wholesale",
      "The A Wholesale Team",
      "A Pty Ltd",
    ]);
    assert.equal(sentB.data.brand.displayName, "B", "a tenant without BRANDING gets its own name");
  });

  test(`${handler}: without a pool, the email goes without branding`, async () => {
    const a = await createTenant(db, "A");
    await sendNotification(email(a));
    assert.equal(sentRequests[0].body.data.brand, undefined);
  });
}