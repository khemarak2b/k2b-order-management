const { k2bnotificationmanagement } = require("../k2b-notification-management-aws-exports");
const { signedFetch } = require("/opt/nodejs/utils/signedFetch");
const { tenantBranding } = require("/opt/nodejs/utils/branding");

/**
 * Get notification API URL from configuration
 */
function getNotificationApiUrl() {
  const notificationApi = k2bnotificationmanagement.aws_cloud_logic_custom.find(
    (api) => api.name === "notificationManagementApi"
  );
  if (!notificationApi) {
    throw new Error("Notification API configuration not found");
  }
  return notificationApi.endpoint;
}

/**
 * Send notification via notification API
 * @param {Object} payload - Notification payload
 * @param {string} payload.to - Email address
 * @param {string} payload.subject - Email subject
 * @param {string} payload.template - Template name
 * @param {Object} payload.data - Template data
 * @param {{ pool?: object }} [options] - with a pool, the tenant's branding is added as data.brand (A1.14)
 */
async function sendNotification(payload, { pool } = {}) {
  const notificationApiUrl = getNotificationApiUrl();

  if (!payload.to) {
    throw new Error("Email address (to) is required");
  }
  if (!payload.subject) {
    throw new Error("Subject is required");
  }
  if (!payload.template) {
    throw new Error("Template is required");
  }
  // A1.12: the notification service refuses an email without its tenant.
  if (!payload.tenantId) {
    throw new Error("tenantId is required");
  }

  const brand = pool ? await loadBrand(pool, payload.tenantId) : null;

  const message = {
    tenantId: payload.tenantId,
    to: payload.to,
    subject: payload.subject,
    template: payload.template,
    data: { ...(payload.data || {}), ...(brand ? { brand } : {}) },
    ...(payload.messageGroupId ? { messageGroupId: payload.messageGroupId } : {}),
    ...(payload.messageDeduplicationId
      ? { messageDeduplicationId: payload.messageDeduplicationId }
      : {}),
  };

  console.log(
    JSON.stringify({
      component: "notification-api-client",
      event: "enqueue-requested",
      template: message.template,
      messageGroupId: message.messageGroupId,
    }),
  );

  try {
    // POST /email uses AWS_IAM auth, so the request is signed with this Lambda's role.
    const response = await signedFetch(`${notificationApiUrl}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
    });

    if (!response.ok) {
      throw new Error(`Notification API error: ${response.status} ${response.statusText}`);
    }

    console.log(
      JSON.stringify({
        component: "notification-api-client",
        event: "enqueue-accepted",
        template: message.template,
        messageGroupId: message.messageGroupId,
      }),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        component: "notification-api-client",
        event: "enqueue-failed",
        template: message.template,
        messageGroupId: message.messageGroupId,
        error: error.message,
      }),
    );
    throw error;
  }
}

/** The tenant's branding for the email, or null (the templates' defaults) if it can't be loaded. */
async function loadBrand(pool, tenantId) {
  try {
    return await tenantBranding(pool, { schema: process.env.ENVIRONMENT, tenantId });
  } catch (error) {
    console.error(JSON.stringify({ component: "notification-api-client", event: "branding-failed", error: error.message }));
    return null;
  }
}

module.exports = { sendNotification, getNotificationApiUrl };
