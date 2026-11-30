// Integration-test stand-in for /opt/nodejs/utils/signedFetch: records requests, sends nothing.
const sentRequests = [];

async function signedFetch(url, options = {}) {
  sentRequests.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined });
  return { ok: true, status: 200, statusText: "OK", json: async () => ({}) };
}

module.exports = { signedFetch, sentRequests };
