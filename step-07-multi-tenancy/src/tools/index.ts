import type { McpServer } from "@modelcontextprotocol/server";
import type { CallerContext } from "../tenant/context";
import { registerAnswerBusinessQuestion } from "./answer-business-question";
import { registerCompareDesigns } from "./compare-designs";
import { registerDescribeSchema } from "./describe-schema";
import { registerCreateOrder } from "./create-order";
import { registerGetSalesSummary } from "./get-sales-summary";
import { registerListCompanyMembers } from "./list-company-members";
import { registerCompanySettings } from "./company-settings";
import { registerListMyCompanies } from "./list-my-companies";
import { registerMemberTools } from "./members";
import { registerListOrders } from "./list-orders";

// One place that registers every tool, called by the per-request factory.
// Every handler gets the request's tenant context, resolved once from the
// verified token (src/tenant). None of them takes a company or user from its input.
export function registerTools(server: McpServer, caller: CallerContext): void {
  const tenant = caller.tenant;
  registerDescribeSchema(server, tenant);
  registerAnswerBusinessQuestion(server, tenant);
  registerCompareDesigns(server, tenant);
  registerListOrders(server, tenant);
  registerGetSalesSummary(server, tenant);
  registerCreateOrder(server, tenant);
  registerListCompanyMembers(server, caller);
  registerListMyCompanies(server, caller);
  registerCompanySettings(server, tenant);
  registerMemberTools(server, caller);
}
