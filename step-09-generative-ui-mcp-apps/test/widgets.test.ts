import { beforeAll, describe, expect, it } from "vitest";
import { request, warmUp } from "./mcp";

interface Tool {
  name: string;
  _meta?: { ui?: { resourceUri?: string } };
}

beforeAll(warmUp, 120_000);

describe("MCP Apps widgets", () => {
  it("links each screen tool to a self-contained ui:// page", async () => {
    const listed = await request<{ tools: Tool[] }>("tools/list");
    const linked = new Map((listed.result?.tools ?? []).filter((t) => t._meta?.ui?.resourceUri).map((t) => [t.name, t._meta!.ui!.resourceUri!]));
    expect([...linked.keys()].sort()).toEqual(["get_sales_summary", "list_orders", "open_order_form"]);

    for (const uri of linked.values()) {
      const read = await request<{ contents: { mimeType: string; text: string }[] }>("resources/read", { uri }, uri);
      const page = read.result?.contents[0];
      expect(page?.mimeType).toBe("text/html;profile=mcp-app");
      // Nothing loaded from outside: the sandboxed frame would block it.
      expect(page?.text).not.toMatch(/<(script|link|img)[^>]+(src|href)=["']https?:/i);
    }
  }, 60_000);
});
