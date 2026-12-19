/**
 * Gives the server's database role (stockroom_connector, migration 0005) a new
 * random password and writes it where it is needed, WITHOUT ever printing it:
 *
 *   npm run db:connector                                            # dev branch -> .dev.vars.connector (for `cf dev`)
 *   npm run db:connector -- --env-file .dev.vars.step-07 --output hyperdrive   # step-07 branch -> hyperdrive.json
 *   npm run db:connector -- --env-file .dev.vars.step-07 --output hyperdrive --binding HYPERDRIVE_DEDICATED_1 --url-var DATABASE_URL_DEDICATED_1   # the enterprise database
 *
 * Why a script: the password must be set by someone allowed to (the branch
 * owner, from the env file) and it must reach Hyperdrive, but it must never
 * enter a chat, a shell history or a commit. Both output files are git-ignored.
 *
 * After `--output hyperdrive`, run the `npx cf hyperdrive create` command it
 * prints in your own terminal, give Claude only the ID it prints, then delete
 * hyperdrive.json.
 *
 * Run it again at any time to rotate the password; that locks out the old one.
 */
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs, parseEnv } from "node:util";
import pg from "pg";
import { describeTarget, loadDatabaseUrl } from "./db-env.ts";

const ROLE = "stockroom_connector";

/** The same database (and sslmode), reached as the connector. Hyperdrive wants Neon's DIRECT host: it pools itself. */
export function connectorUrl(ownerUrl: string, password: string): URL {
  const url = new URL(ownerUrl);
  url.username = ROLE;
  url.password = password;
  url.hostname = url.hostname.replace("-pooler", "");
  return url;
}

/** Sets a new random password. Returns it, for the caller to write to a file and nothing else. */
export async function rotateConnectorPassword(ownerUrl: string): Promise<string> {
  // Hex only, so it is safe inside the SQL string literal ALTER ROLE needs
  // (it can't take a parameter) and inside a URL.
  const password = randomBytes(24).toString("hex");
  const owner = new pg.Client({ connectionString: ownerUrl });
  owner.on("error", (err) => console.error(`database connection error: ${err.message}`));
  await owner.connect();
  try {
    await owner.query(`ALTER ROLE ${ROLE} PASSWORD '${password}'`);
  } finally {
    await owner.end();
  }
  return password;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "env-file": { type: "string", default: ".dev.vars" },
      output: { type: "string", default: "local" },
      // Which Hyperdrive config this is for: the shared database (default) or a dedicated one.
      binding: { type: "string", default: "HYPERDRIVE" },
      // Which variable in the env file holds the owner connection string.
      "url-var": { type: "string", default: "DATABASE_URL" },
    },
  });
  const envFile = values["env-file"];
  try {
    if (values.output !== "local" && values.output !== "hyperdrive") throw new Error('--output must be "local" or "hyperdrive".');
    const binding = values.binding;
    if (binding !== "HYPERDRIVE" && binding !== "HYPERDRIVE_DEDICATED_1") throw new Error('--binding must be "HYPERDRIVE" or "HYPERDRIVE_DEDICATED_1".');
    const ownerUrl = loadDatabaseUrl(envFile, values["url-var"]);
    console.log(`Setting a new password for ${ROLE} on ${describeTarget(ownerUrl, envFile)}`);
    const password = await rotateConnectorPassword(ownerUrl);
    const url = connectorUrl(ownerUrl, password);

    // Prove it works, and that it really is the limited role, before saving it.
    const check = new pg.Client({ connectionString: url.toString() });
    await check.connect();
    try {
      const { rows } = await check.query<{ user: string; bypass: boolean }>(
        "SELECT current_user AS user, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass",
      );
      if (rows[0]?.user !== ROLE || rows[0].bypass) throw new Error(`Connected as ${rows[0]?.user}, bypassrls=${rows[0]?.bypass}: not the limited role.`);
    } finally {
      await check.end();
    }
    console.log(`Signed in as ${ROLE}: it does not bypass row-level security.`);

    if (values.output === "local") {
      // .dev.vars.connector is read by cloudflare.config.ts for `cf dev`. Each
      // binding has its own variable; keep the others when updating one.
      const variable = binding === "HYPERDRIVE" ? "HYPERDRIVE_LOCAL_URL" : `${binding}_LOCAL_URL`;
      let existing: Record<string, string> = {};
      try {
        existing = parseEnv(await readFile(".dev.vars.connector", "utf8")) as Record<string, string>;
      } catch {
        // No file yet.
      }
      existing[variable] = url.toString();
      await writeFile(".dev.vars.connector", `${Object.entries(existing).map(([k, v]) => `${k}=${v}`).join("\n")}\n`, { mode: 0o600 });
      console.log("Wrote .dev.vars.connector (git-ignored). `npm run dev` now reaches this branch through Hyperdrive's local mode.");
    } else {
      const request = {
        name: binding === "HYPERDRIVE" ? "learn-mcp-step-07" : `learn-mcp-step-07-${binding.toLowerCase().replace(/_/g, "-").replace("hyperdrive-", "")}`,
        origin: { scheme: "postgres", host: url.hostname, port: 5432, database: url.pathname.slice(1), user: ROLE, password },
        // Off: a cache that doesn't know the company set in each transaction could
        // give one company another's rows (book lesson 19.9).
        caching: { disabled: true },
      };
      await writeFile("hyperdrive.json", `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600 });
      console.log('Wrote hyperdrive.json (git-ignored). Now run, in this folder:\n  npx cf hyperdrive create --body "$(cat hyperdrive.json)"');
      console.log("Then give Claude only the ID it prints, and delete hyperdrive.json.");
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
