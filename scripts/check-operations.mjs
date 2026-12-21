// Read-only maintainer check. Keep it independent from trust publication
// so a permissions or settings problem cannot delay a revocation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const repo = "daena-archive/plugin-registry";
const api = (path) =>
  JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", `repos/${repo}/${path}`], { encoding: "utf8" }));

const effective = api("rules/branches/main");
const rules = [];
for (const id of new Set(effective.filter((r) => r.ruleset_source === repo).map((r) => r.ruleset_id))) {
  const settings = api(`rulesets/${id}`);
  // A read-only response may omit bypass_actors. Require explicit evidence.
  if (settings.enforcement === "active" && settings.bypass_actors?.length === 0)
    rules.push(...effective.filter((r) => r.ruleset_id === id));
}
const requires = (type, predicate = () => true) =>
  assert(rules.some((r) => r.type === type && predicate(r.parameters)), `Missing effective ${type} rule without bypass`);

requires("pull_request", (p) => p.required_approving_review_count >= 1 && p.dismiss_stale_reviews_on_push);
requires("required_status_checks", (p) =>
  p.strict_required_status_checks_policy &&
  p.required_status_checks.some((check) => check.context === "validate" && check.integration_id === 15368)
);
requires("non_fast_forward");
requires("deletion");
assert.equal(api("actions/workflows/publish.yml").state, "active");
assert.equal(api("pages").build_type, "workflow");
assert.equal(api("environments/github-pages").deployment_branch_policy?.custom_branch_policies, true);
const policy = api("environments/github-pages/deployment-branch-policies");
assert.equal(policy.total_count, 1, "Pages should allow only main");
assert.equal(policy.branch_policies[0].type, "branch");
assert.equal(policy.branch_policies[0].name, "main");
console.log("Verified main review, validation, push and deletion rules and Pages deployment settings.");
