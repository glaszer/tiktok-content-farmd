import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

const root = process.cwd();
const configPath = resolve(root, "cloudflare/wrangler.jsonc");
const configText = readFileSync(configPath, "utf8");
// Wrangler JSONC supports comments; this config intentionally uses no comment syntax
// inside strings, so strip line comments before parsing.
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));
const checks = [];

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
}

function readKeyNames(path) {
  if (!existsSync(path)) return new Set();
  return new Set(readFileSync(path, "utf8").split(/\r?\n/)
    .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1])
    .filter(Boolean));
}

const d1 = config.d1_databases?.find((item) => item.binding === "DB");
const d1Id = d1?.database_id ?? "";
const validD1Id = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(d1Id)
  && !/^0+$/.test(d1Id.replaceAll("-", ""));
check("D1 database ID", validD1Id, !d1 ? "DB binding missing" : validD1Id ? "configured" : "placeholder or invalid UUID");

const aiEnabled = String(config.vars?.WORKERS_AI_ENABLED ?? "").toLowerCase();
check("Workers AI fail-closed", aiEnabled === "false", `WORKERS_AI_ENABLED=${aiEnabled || "unset"}`);

const r2 = config.r2_buckets?.find((item) => item.binding === "MEDIA_BUCKET");
check("R2 binding", Boolean(r2?.bucket_name), r2?.bucket_name ?? "MEDIA_BUCKET binding missing");

const producers = new Set((config.queues?.producers ?? []).map((item) => item.queue));
const consumers = new Set((config.queues?.consumers ?? []).map((item) => item.queue));
const queueNames = [...producers];
const queueConfigValid = queueNames.length > 0
  && queueNames.every((name) => consumers.has(name))
  && (config.queues?.consumers ?? []).every((item) => !item.dead_letter_queue || consumers.has(item.dead_letter_queue));
check("Queue config consistency", queueConfigValid,
  `producers=${queueNames.join(",") || "none"}; consumers=${[...consumers].join(",") || "none"}`);

const migrationDir = resolve(root, "cloudflare/migrations");
const migrations = readdirSync(migrationDir).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
const migrationNumbers = migrations.map((name) => Number(name.split("_", 1)[0]));
const migrationsOrdered = migrations.length > 0 && migrationNumbers.every((number, index) => number === index + 1);
check("D1 migrations", migrationsOrdered, migrations.join(", ") || "none found");

let remote = "";
try {
  remote = execFileSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
  // No origin configured; do not attempt network access.
}
check("Git origin", Boolean(remote), remote ? "origin configured" : "no origin remote");

const workflowDir = resolve(root, ".github/workflows");
const workflows = existsSync(workflowDir) ? readdirSync(workflowDir).filter((name) => /\.(yml|yaml)$/i.test(name)) : [];
check("GitHub Actions workflow", workflows.length > 0, workflows.join(", ") || "no workflow files");
const renderWorkflowPath = resolve(workflowDir, "render-demo.yml");
const renderWorkflow = existsSync(renderWorkflowPath) ? readFileSync(renderWorkflowPath, "utf8") : "";
const manualOnly = renderWorkflow.includes("workflow_dispatch:") && !/^\s{2}schedule:/m.test(renderWorkflow);
check("Render workflow is manual-only", manualOnly, manualOnly ? "workflow_dispatch; no schedule" : "manual-only trigger missing or schedule detected");
const renderWiring = ["aws s3 cp", "r2.cloudflarestorage.com", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "register-render", "CLOUDFLARE_ACCOUNT_ID", "TCF_WORKER_URL", "TCF_ADMIN_TOKEN"]
  .every((value) => renderWorkflow.includes(value));
check("Render upload and registration wiring", renderWiring, renderWiring ? "Scoped R2 S3 upload, Worker registration and required secret names present" : "workflow wiring incomplete");
const actionsPinned = renderWorkflow.includes("actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683")
  && renderWorkflow.includes("actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020");
check("GitHub Actions are commit-pinned", actionsPinned, actionsPinned ? "checkout and setup-node use immutable commit references" : "one or more third-party actions are not pinned to reviewed commits");
const serialized = /cancel-in-progress:\s*false/.test(renderWorkflow) && /group:\s*tcf-render-/.test(renderWorkflow);
check("Render workflow concurrency", serialized, serialized ? "same-ref runs are serialized without cancellation" : "concurrency group or non-cancel behavior missing");
check("No automatic TikTok publishing", !/\/api\/publish|tiktok[^\n]*publish/i.test(renderWorkflow), "render workflow contains no TikTok publish step");

const localVars = readKeyNames(resolve(root, "cloudflare/.dev.vars"));
check("Local admin secret name", localVars.has("ADMIN_TOKEN"), "cloudflare/.dev.vars key name only; value not read or printed");

console.log("TikTok Content Farm — offline deployment preflight");
console.log("No network requests, resource creation, deployment, or AI inference were performed.\n");
for (const item of checks) {
  console.log(`${item.ok ? "PASS" : "BLOCK"}  ${item.name}: ${item.detail}`);
}
const blocked = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - blocked.length}/${checks.length} checks passed; ${blocked.length} blocker(s).`);
if (blocked.length) process.exitCode = 1;
