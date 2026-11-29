import type { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./get-time";
import { registerGreet } from "./greet";

// One place that registers every tool, called by the per-request factory.
export function registerTools(server: McpServer): void {
  registerGreet(server);
  registerGetTime(server);
}
