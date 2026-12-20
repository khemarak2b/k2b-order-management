/**
 * Audit records name the person who acted. Admin actors arrive with a name and email; Customer App actors arrive
 * with only their user id, so the Audit Logs page showed a number. This fills in a customer actor's name and email
 * from their user row, in the caller's tenant, when the record is written. Never throws: if the lookup fails, the
 * record is sent as it was.
 *
 * The same file is in k2b-user-management's layer; change both.
 */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/i;

async function fillCustomerActor(eventPayload, req, { schema = process.env.ENVIRONMENT } = {}) {
  const actor = eventPayload?.actor;
  if (!actor || actor.type !== "CUSTOMER" || actor.name || !req?.pool?.query) return eventPayload;
  const userId = Number(actor.id);
  if (!Number.isInteger(userId) || userId <= 0 || !SCHEMA_NAME.test(schema || "")) return eventPayload;
  try {
    const { rows } = await req.pool.query(
      `SELECT first_name, last_name, email FROM ${schema}.users
       WHERE id = $1 AND ($2::uuid IS NULL OR tenant_id = $2::uuid)`,
      [userId, req.actor?.tenantId || null],
    );
    const user = rows[0];
    if (!user) return eventPayload;
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.email || "";
    return { ...eventPayload, actor: { ...actor, name, email: actor.email || user.email || "" } };
  } catch (error) {
    console.error("Audit actor lookup failed", { userId, errorMessage: error.message });
    return eventPayload;
  }
}

module.exports = { fillCustomerActor };
