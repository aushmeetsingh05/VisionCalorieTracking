// Creates a login code. Usage: node scripts/add-user.js "Name" [--remote]
// Only a hash is stored, so a lost code can't be recovered: run this again with
// the same name to replace it (that also signs the person out everywhere).
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const name = args.filter((a) => !a.startsWith("--")).join(" ").trim();
if (!name) {
  console.error('Usage: node scripts/add-user.js "Name"   (add --remote for the hosted app)');
  process.exit(1);
}

const wrangler = "node_modules/wrangler/bin/wrangler.js";
if (!existsSync(wrangler)) {
  console.error("Run npm install first, from the project folder.");
  process.exit(1);
}

const alphabet = "abcdefghjkmnpqrstuvwxyz23456789".slice(0, 30);
let raw = "";
while (raw.length < 16) {
  const b = randomBytes(1)[0];
  if (b < 240) raw += alphabet[b % 30]; // 240 = 8 * 30, keeps every letter equally likely
}
const code = raw.match(/.{4}/g).join("-");
const hash = createHash("sha256").update(raw).digest("hex");
const q = (s) => `'${s.replaceAll("'", "''")}'`;

const file = `.add-user-${randomUUID()}.sql`;
writeFileSync(
  file,
  `DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE name = ${q(name)});
UPDATE users SET code_hash = ${q(hash)} WHERE name = ${q(name)};
INSERT INTO users (id, name, code_hash) SELECT ${q(randomUUID())}, ${q(name)}, ${q(hash)}
  WHERE NOT EXISTS (SELECT 1 FROM users WHERE name = ${q(name)});
`
);
const run = spawnSync(
  process.execPath,
  [wrangler, "d1", "execute", "calories", remote ? "--remote" : "--local", "--yes", `--file=${file}`],
  { encoding: "utf8" }
);
rmSync(file);
if (run.status !== 0) {
  console.error(run.stdout + run.stderr);
  process.exit(1);
}
console.log(`\nLogin code for ${name} (${remote ? "hosted app" : "this computer only"}):\n\n    ${code}\n\nSave it now. It isn't stored anywhere and can't be shown again.\n`);
