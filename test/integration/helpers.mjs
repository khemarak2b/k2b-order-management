// T0.2: shared setup for integration tests. Real service code against a throwaway Postgres
// built from k2b-db-migrations (vendored as @k2b/db-migrations), never RDS.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Module from "node:module";
import { randomUUID } from "node:crypto";
import { startTestDatabase } from "@k2b/db-migrations/testing";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FUNCTIONS = path.resolve(here, "../../amplify/backend/function");
const LAYER = path.join(FUNCTIONS, "k2bordermanagementlayer/lib/nodejs");
const STUBS = path.join(here, "stubs");

// In Lambda, /opt/nodejs/... is the layer. Five things are stubbed instead:
// - database/db.js, so code gets the test database's pool rather than RDS credentials
// - auditClient, so no request leaves the test (events are recorded in auditEvents)
// - signedFetch, so no email is queued (requests are recorded in sentRequests)
// - the generated *-aws-exports.js files, which CI doesn't have (they come from S3 at deploy time)
// - the invoice handler's PDF and S3 packages, which the test install doesn't have
const STUBBED = {
  "/opt/nodejs/database/db": "db.cjs",
  "/opt/nodejs/utils/auditClient": "auditClient.cjs",
  "/opt/nodejs/utils/signedFetch": "signedFetch.cjs",
  "puppeteer-core": "unavailable.cjs",
  "@sparticuz/chromium": "unavailable.cjs",
  handlebars: "unavailable.cjs",
  "@aws-sdk/client-s3": "unavailable.cjs",
  "@aws-sdk/s3-request-presigner": "unavailable.cjs",
};
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (STUBBED[request]) return path.join(STUBS, STUBBED[request]);
  if (request.startsWith("/opt/nodejs/")) {
    return originalResolve.call(this, path.join(LAYER, request.slice("/opt/nodejs/".length)), ...rest);
  }
  if (/-aws-exports(\.js)?$/.test(request)) return path.join(STUBS, "aws-exports.cjs");
  try {
    return originalResolve.call(this, request, ...rest);
  } catch (error) {
    // Lambda finds packages the handler doesn't ship in the layer's /opt/nodejs/node_modules.
    if (error.code !== "MODULE_NOT_FOUND" || request.startsWith(".") || path.isAbsolute(request)) throw error;
    return originalResolve.call(this, request, rest[0], rest[1], { paths: [LAYER] });
  }
};

/** require() for handler code, relative to amplify/backend/function. */
export const requireHandler = createRequire(path.join(FUNCTIONS, "_"));
const requireHere = createRequire(import.meta.url);
export const { auditEvents } = requireHere("./stubs/auditClient.cjs");
export const { sentRequests } = requireHere("./stubs/signedFetch.cjs");
const { usePool } = requireHere("./stubs/db.cjs");
const exportsStub = requireHere("./stubs/aws-exports.cjs");
const requireLayer = createRequire(path.join(LAYER, "_"));
const { scopeCondition } = requireLayer("@k2b/platform-lib/permissions");

// The services use ENVIRONMENT as the schema. Set it before any handler module loads,
// because the access middleware checks it at construction.
process.env.ENVIRONMENT = "dev";

/** Starts the database, and points the layer's getDbPool at it. */
export async function startDb() {
  const db = await startTestDatabase({ schema: "dev" });
  process.env.ENVIRONMENT = db.schema;
  usePool(db.pool);
  return db;
}

/** A customer's own-records scope, as access.byUser(req) returns it (A1.10). */
export const selfScope = (user) => (alias, params) =>
  scopeCondition(
    { kind: "CUSTOMER", userId: user.id, tenantId: user.tenant_id, organisation: null },
    "self",
    { tenant: `${alias}.tenant_id`, self: `${alias}.user_id` },
    params,
  );

let seq = 0;
const next = () => ++seq;

/** Creates a tenant whose Shopify store is <code>.example.test, and returns its id. */
export async function createTenant(db, code = `T${next()}`) {
  const { rows } = await db.query(
    `INSERT INTO dev.tenants (code, name, shopify_store_id, shopify_store_domain) VALUES ($1, $1, $1, $2) RETURNING id`,
    [code, `${code.toLowerCase()}.example.test`],
  );
  return rows[0].id;
}

/** A customer in the tenant (a pre-organisation customer, D-17, unless fields say otherwise). */
export async function insertUser(db, tenantId, fields = {}) {
  const n = next();
  const { rows } = await db.query(
    `INSERT INTO dev.users (tenant_id, cognito_sub, first_name, last_name, email, status)
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE') RETURNING *`,
    [tenantId, fields.cognito_sub ?? randomUUID(), "Test", `User${n}`, fields.email ?? `user${n}@example.test`],
  );
  return rows[0];
}

export async function insertAdmin(db, tenantId, fields = {}) {
  const n = next();
  const { rows } = await db.query(
    // Admins have an authenticator app set up (A1.18) unless a test says { mfa: false }.
    // R2.13: HO staff have every permission set, as existing staff were given, unless a test says { permissionSets }.
    `INSERT INTO dev.admin_users (tenant_id, cognito_sub, first_name, last_name, email, role, status, is_platform_admin,
       mfa_enabled_at, permission_sets)
     VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, ${fields.mfa === false ? "NULL" : "now()"}, $8) RETURNING *`,
    [
      fields.platform ? null : tenantId,
      fields.cognito_sub ?? randomUUID(),
      fields.first_name ?? "Ada",
      fields.last_name ?? "Admin",
      `admin${n}@example.test`,
      fields.role ?? "ADMIN",
      Boolean(fields.platform),
      fields.permissionSets ?? ((fields.role ?? "ADMIN") === "ADMIN" ? ["SALES", "WAREHOUSE", "FINANCE"] : []),
    ],
  );
  return rows[0];
}

/** A product with one variant in the tenant. Prices are strings or null, as Postgres numerics. */
export async function insertVariant(
  db,
  tenantId,
  { price = "20.00", variantWholesale = null, productWholesale = null } = {},
) {
  const n = next();
  const product = (
    await db.query(
      `INSERT INTO dev.products (tenant_id, shopify_id, name, title, wholesale_price) VALUES ($1, $2, $3, $3, $4) RETURNING *`,
      [tenantId, `gid://shopify/Product/${n}`, `Product ${n}`, productWholesale],
    )
  ).rows[0];
  const variant = (
    await db.query(
      `INSERT INTO dev.product_variants (tenant_id, product_id, shopify_variant_id, price, wholesale_price)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [tenantId, product.id, `gid://shopify/ProductVariant/${n}`, price, variantWholesale],
    )
  ).rows[0];
  return { product, variant };
}

/** The identity header API Gateway's verified identity becomes, for a sub in one of the stub pools. */
export function identity(pool, sub) {
  const id = pool === "admin" ? exportsStub.k2badminidp.aws_user_pools_id : exportsStub.k2bidp.aws_user_pools_id;
  const issuer = `cognito-idp.ap-southeast-2.amazonaws.com/${id}`;
  return { "x-cognito-authentication-provider": `${issuer},${issuer}:CognitoSignIn:${sub}` };
}
