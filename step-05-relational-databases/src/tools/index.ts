import type { McpServer } from "@modelcontextprotocol/server";
import type { CallerContext } from "../auth/identity";
import { registerAnswerBusinessQuestion } from "./answer-business-question";
import { registerCompareDesigns } from "./compare-designs";
import { registerDescribeSchema } from "./describe-schema";
import { registerListCompanyMembers } from "./list-company-members";

// One place that registers every tool, called by the per-request factory.
// The company is the caller's, from their verified token: each sales tool gets
// it here, and none of them takes a company from its input.
export function registerTools(server: McpServer, caller: CallerContext): void {
  const orgId = caller.identity.orgId;
  registerDescribeSchema(server, orgId);
  registerAnswerBusinessQuestion(server, orgId);
  registerCompareDesigns(server, orgId);
  registerListCompanyMembers(server, caller);
}
