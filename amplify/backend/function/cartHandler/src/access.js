// Route access for this handler (A1.10). The pool ids come from the IDP stacks' generated exports, which
// build.sh and deploy.sh copy in; a missing one stops the Lambda at cold start.
const { k2bidp } = require("./k2b-idp-aws-exports");
const { k2badminidp } = require("./k2b-admin-idp-aws-exports");
const { createOrderAccess } = require("/opt/nodejs/utils/orderAccess");

module.exports = createOrderAccess({
  pools: { customer: k2bidp?.aws_user_pools_id, admin: k2badminidp?.aws_user_pools_id },
});