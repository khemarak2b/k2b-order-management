// Integration-test stand-in for the layer's auditClient: records events instead of sending them.
const auditEvents = [];
module.exports = {
  auditEvents,
  emitAuditEvent: async (event) => {
    auditEvents.push(event);
  },
};