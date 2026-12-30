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
import { registerAddPolicyDocument } from "./add-policy-document";
import { registerFindProducts } from "./find-products";
import { registerSearchSalesPolicy } from "./search-sales-policy";
import { registerOpenOrderForm } from "./open-order-form";
import { registerWidgets } from "../widgets";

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
  registerOpenOrderForm(server, tenant);
  registerWidgets(server);
  registerListCompanyMembers(server, caller);
  registerListMyCompanies(server, caller);
  registerSearchSalesPolicy(server, tenant);
  registerFindProducts(server, tenant);
  registerAddPolicyDocument(server, tenant);
  registerCompanySettings(server, tenant);
  registerMemberTools(server, caller);
}
