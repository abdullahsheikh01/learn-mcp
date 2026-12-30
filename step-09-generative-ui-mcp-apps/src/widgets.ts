/// <reference path="./raw.d.ts" />
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import orderForm from "../widgets/dist/order-form/index.html?raw";
import ordersTable from "../widgets/dist/orders-table/index.html?raw";
import salesChart from "../widgets/dist/sales-chart/index.html?raw";

/** Each screen's address. A tool points at one in its _meta.ui.resourceUri. */
export const WIDGET_URI = {
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
} as const;

const SCREENS = [
  { name: "Orders table", uri: WIDGET_URI.ordersTable, html: ordersTable },
  { name: "Sales chart", uri: WIDGET_URI.salesChart, html: salesChart },
  { name: "Order form", uri: WIDGET_URI.orderForm, html: orderForm },
];

/**
 * The HTML is the same for every company and holds no data; data arrives only
 * through tool results. No csp is declared, so the frame may reach no outside domain.
 */
export function registerWidgets(server: McpServer): void {
  for (const { name, uri, html } of SCREENS) {
    registerAppResource(server, name, uri, {}, async () => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }] }));
  }
}
