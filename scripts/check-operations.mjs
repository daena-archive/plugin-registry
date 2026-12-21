// Read-only maintainer check. Keep it independent from trust publication
// so a permissions or settings problem cannot delay a revocation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const repo = "daena-archive/plugin-registry";
const api = (path, ...flags) =>
  JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", `repos/${repo}/${path}`, ...flags], { encoding: "utf8" }));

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

// A sole maintainer cannot approve their own PR. Count all pages so a
// second writer granted access through a team also triggers the check.
const collaborators = api("collaborators?per_page=100", "--paginate", "--slurp").flat();
assert(collaborators.every((c) => typeof c.permissions?.push === "boolean"), "Cannot verify write access");
const writers = collaborators.filter((c) => c.permissions.push);
assert(writers.length > 0, "No registry maintainer with write access found");
const minimumApprovals = writers.length === 1 ? 0 : 1;
requires("pull_request", (p) => p.required_approving_review_count >= minimumApprovals && p.dismiss_stale_reviews_on_push);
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
console.log(`Verified PR protections for ${writers.length} writer(s), required validation and Pages deployment settings.`);
