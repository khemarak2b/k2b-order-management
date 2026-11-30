const express = require("express");
const cors = require("cors");
const { createOriginCheck, corsOptions } = require("/opt/nodejs/utils/cors");
const serverless = require("serverless-http");
const { getDbPool } = require("/opt/nodejs/database/db");
// Stop at cold start if ENVIRONMENT (the DB schema) is missing, rather than default to dev.
require("/opt/nodejs/utils/environment").requireEnvironment();
const orderRoutes = require("./routes/orders");
const { extractAndInjectCognitoAuth } = require("/opt/nodejs/utils/cognitoExtractor");

let pool = null; // Module-level pool, reused across Lambda invocations

const getPool = async () => {
  if (!pool) {
    pool = await getDbPool();
  }
  return pool;
};

const app = express();

// A1.15: allowed origins are the hosts in tenant_domains (@k2b/platform-lib cors), not a list kept here.
// An unknown origin gets no CORS headers, so the browser blocks it; every route still checks its caller.
app.use(cors(corsOptions(createOriginCheck({ schema: process.env.ENVIRONMENT, getPool }))));
app.use(express.json());

// Attach pool to request object
app.use(async (req, res, next) => {
  req.pool = await getPool();
  next();
});

// Attach Lambda event context for auth middleware
app.use((req, res, next) => {
  // serverless-http doesn't directly expose event, so we extract Cognito info from headers
  // API Gateway passes Cognito info in custom headers
  const cognitoAuth = req.get("x-cognito-authentication-provider");
  if (cognitoAuth) {
    req.cognitoAuthProvider = cognitoAuth;
  }
  next();
});

// User routes (regular Cognito user pool)
app.use("/orders", orderRoutes);

const handler = serverless(app);

exports.handler = async (event, context) => {
  const requestId = context.awsRequestId;

  console.log(`[${requestId}] Lambda event:`, JSON.stringify(event, null, 2));

  try {
    // Extract and inject Cognito auth info
    extractAndInjectCognitoAuth(event, requestId);
    injectAuditRequestContext(event, context);

    const response = await handler(event, context);
    return response;
  } catch (error) {
    console.error(`[${requestId}] Handler error:`, error);
    throw error;
  }
};

function injectAuditRequestContext(event, context) {
  stripClientAuditHeaders(event);
  const claims = event?.requestContext?.authorizer?.claims || {};
  const tenantId = claims.tenantId || claims.tenant_id || claims["custom:tenantId"];
  const correlationId =
    getEventHeader(event, "x-correlation-id") ||
    event?.requestContext?.requestId ||
    context?.awsRequestId;
  setTrustedHeader(event, "x-k2b-audit-tenant-id", tenantId);
  setTrustedHeader(
    event,
    "x-k2b-audit-request-id",
    event?.requestContext?.requestId || context?.awsRequestId,
  );
  if (correlationId) setEventHeader(event, "x-correlation-id", correlationId);
}

function getEventHeader(event, name) {
  const headers = event?.headers || {};
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : "";
}

function setTrustedHeader(event, name, value) {
  deleteEventHeader(event, name);
  if (value !== undefined && value !== null && value !== "") setEventHeader(event, name, String(value));
}

function setEventHeader(event, name, value) {
  event.headers = event.headers || {};
  deleteEventHeader(event, name);
  event.headers[name] = value;
}

// Audit headers are only ever set here, from trusted context, so drop every
// client-sent one first, including any this handler doesn't set.
function stripClientAuditHeaders(event) {
  for (const headers of [event?.headers, event?.multiValueHeaders]) {
    if (!headers) continue;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase().startsWith("x-k2b-audit-")) delete headers[key];
    }
  }
}

// serverless-http merges multiValueHeaders into the request, so a header must
// be removed from both maps or a client-sent copy survives.
function deleteEventHeader(event, name) {
  for (const headers of [event?.headers, event?.multiValueHeaders]) {
    if (!headers) continue;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
    }
  }
}
