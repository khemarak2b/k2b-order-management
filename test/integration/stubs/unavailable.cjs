// Integration-test stand-in for packages the invoice handler uses to render and store PDFs (puppeteer,
// chromium, handlebars, the S3 client). Lambda has them, but the test install doesn't. Loading works, and so
// does set-up at module load (registerHelper, new S3Client); anything that would do real work throws.
const unavailable = () => {
  throw new Error("not available in integration tests");
};
function Stub() {
  if (new.target) return { send: async () => unavailable() };
  return unavailable();
}
module.exports = new Proxy(
  {},
  {
    get: (_, key) => {
      if (key === "__esModule") return false;
      if (key === "registerHelper") return () => {};
      return Stub;
    },
  },
);