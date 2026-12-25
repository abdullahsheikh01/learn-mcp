import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * Opens one connection through Hyperdrive, runs `fn` with it, and always
 * closes it.
 *
 * A new Client for every call, never one kept at module level: a Worker may
 * not reuse a connection across requests (it belongs to the request that
 * opened it), and keeping state in the Worker's memory between requests is
 * exactly what this bootcamp avoids. Hyperdrive keeps the REAL connections to
 * Neon open and pooled, so a new Client per call is cheap: connecting to it is
 * fast, and Neon never sees one connection per request.
 *
 * Hyperdrive's query caching is OFF for this database (see
 * cloudflare.config.ts): a cache that doesn't know which company a
 * transaction set could hand one company another's rows (book lesson 19.9).
 *
 * `connectionString` is only overridden by the tests (to reach a server that
 * isn't there); the server always connects through the HYPERDRIVE binding, as
 * the least-privilege connector role.
 *
 * Only the tenant helper (src/db/tenant.ts) calls this. Tools never import
 * `pg` or this file: they call forTenant, so every query runs in a
 * transaction that names the company.
 */
export async function withDb<T>(
  fn: (db: Client) => Promise<T>,
  connectionString: string = env.HYPERDRIVE.connectionString,
): Promise<T> {
  const client = new Client({ connectionString });

  // A pg Client is an EventEmitter. If the connection drops while it is idle
  // (Neon restarts or scales to zero, the network blips), it emits "error".
  // An "error" event with no listener is thrown as an uncaught exception,
  // which would crash the request with nothing useful in the logs. With a
  // listener it is logged instead, and the query that was running fails with
  // a normal error the tool can turn into a recoverable message.
  // Only the message is logged: never the connection string, which holds a password.
  //
  // Once WE have closed the connection, the Workers socket still reports
  // "This socket has been closed." as it shuts down (seen twice per call in
  // the deployed Worker's logs). That's the normal end of a connection, not a
  // fault, so it isn't logged as an error: the logs keep only real ones.
  let closing = false;
  client.on("error", (err) => {
    if (closing) return;
    console.error(JSON.stringify({ event: "db_client_error", message: err.message }));
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Close even when fn throws, so no connection is left open.
    closing = true;
    await client.end().catch((err: unknown) => {
      console.error(JSON.stringify({ event: "db_client_end_error", message: String(err) }));
    });
  }
}
