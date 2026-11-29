/**
 * Route access for the order service's four handlers (A1.10), built on @k2b/platform-lib's createAccess.
 *
 *   const access = createOrderAccess({ pools });
 *   router.get("/:id", ...access.customer("orders.t1.view"), access.load((req) => getOrder(req.pool, id, access.orders(req))), handler);
 *
 * After the access chain:
 *   req.actor       the caller (platform-lib)
 *   req.user        the shape the controllers and audit modules already read: { id } for customers,
 *                   { adminId, role, email, name } for admins, plus tenantId
 *   req.tenantId    the caller's tenant, for every insert
 *
 * Orders, carts and invoices hold user_id as text and have no organisation columns yet (Stage 4 adds
 * seller and buyer), so the scopes are expressed through the user:
 *   self          the caller's own rows
 *   organisation  rows of users in the caller's organisation
 *   book          the same as organisation for now. A distributor's wholesalers' orders and invoices come
 *                 with the seller columns (S6, S7); until then nothing outside the caller's organisation
 *                 is reachable, which is the closed side.
 */
const { createAccess } = require("./access");

const ORDER_SCHEMA = () => process.env.ENVIRONMENT;

function createOrderAccess({ pools, schema = ORDER_SCHEMA() } = {}) {
  const access = createAccess({ schema, pools });

  async function adminDetails(pool, adminId) {
    const { rows } = await pool.query(`SELECT first_name, last_name, email FROM ${schema}.admin_users WHERE id = $1`, [
      adminId,
    ]);
    return rows[0] || {};
  }

  const asUser = async (req, res, next) => {
    try {
      const actor = req.actor;
      req.tenantId = actor.tenantId;
      if (actor.kind === "ADMIN") {
        const admin = await adminDetails(req.pool, actor.adminId);
        req.user = {
          sub: actor.sub,
          isAdmin: true,
          adminId: actor.adminId,
          role: actor.role,
          tenantId: actor.tenantId,
          email: admin.email || "",
          name: [admin.first_name, admin.last_name].filter(Boolean).join(" ") || admin.email || "",
        };
      } else {
        req.user = { sub: actor.sub, id: actor.userId, isAdmin: false, tenantId: actor.tenantId };
      }
      next();
    } catch (error) {
      next(error);
    }
  };

  const orgUsers = (alias) => (p, actor) =>
    `${alias}.user_id IN (SELECT u.id::text FROM ${schema}.users u WHERE u.org_id = ${p(actor.organisation.id)})`;

  /**
   * The caller's scope for a table that holds user_id, as a function (alias, params) => SQL condition.
   * Always includes the tenant.
   */
  const byUser = (req) => (alias, params) =>
    req.scope(
      {
        tenant: `${alias}.tenant_id`,
        self: `${alias}.user_id`,
        organisation: orgUsers(alias),
        book: orgUsers(alias),
      },
      params,
    );

  /** Loads the one resource the route acts on, within the caller's scope: 404 if it's outside it. */
  const load = (fetch) => async (req, res, next) => {
    try {
      const resource = await fetch(req);
      if (!resource) return res.status(404).json({ error: "Resource not found" });
      req.resource = resource;
      next();
    } catch (error) {
      next(error);
    }
  };

  /** The request's user id (param or body) must be the caller's own: 403 otherwise. */
  const requireSelf = (getter) => (req, res, next) => {
    const userId = getter(req);
    if (userId === undefined || userId === null || userId === "") {
      return res.status(400).json({ error: "User ID is required" });
    }
    if (String(userId) !== String(req.actor.userId)) {
      return res.status(403).json({ error: "You don't have permission to access this resource" });
    }
    next();
  };

  return {
    customer: (permission) => [...access.customer(permission), asUser],
    admin: (permission) => [...access.admin(permission), asUser],
    byUser,
    load,
    requireSelf,
  };
}

/** A tenant-only condition for code that already holds the tenant (an admin's or an order's). */
const tenantOnly = (tenantId) => (alias, params) => `${alias}.tenant_id = $${params.push(tenantId)}`;

module.exports = { createOrderAccess, tenantOnly };
