// Integration-test stand-in for the generated <service>-aws-exports.js files. The endpoints are never
// reached: route tests replace fetch.
const api = (name) => ({ aws_cloud_logic_custom: [{ name, endpoint: "http://services.example.test" }] });
module.exports = {
  k2bidp: { aws_user_pools_id: "ap-southeast-2_customerTest" },
  k2badminidp: { aws_user_pools_id: "ap-southeast-2_adminTest" },
  k2bproductmanagement: api("productManagementApi"),
  k2bnotificationmanagement: api("notificationManagementApi"),
};