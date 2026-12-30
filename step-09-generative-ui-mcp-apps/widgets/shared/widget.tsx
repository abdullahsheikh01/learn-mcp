/**
 * What every widget shares: connect to the host, follow its theme, and keep the
 * tool's arguments and result. Only the standard MCP Apps APIs, so the same
 * file works in Claude and ChatGPT.
 *
 * Everything from the tool result is business data typed by people. React shows
 * it as text; no widget ever sets HTML from it.
 */
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

export function textOf(result: ToolResult): string {
  return result.content.map((c) => (c.type === "text" ? c.text : "")).join(" ").trim();
}

/** Calls a server tool through the host, as the signed-in user. Throws the tool's own message. */
export async function callTool<T>(app: App, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(textOf(result) || "The server could not do that.");
  return result.structuredContent as T;
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const money = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 2 });

export interface WidgetProps<T> {
  app: App;
  data: T;
  args: Record<string, unknown>;
}

function Widget<T>({ name, View }: { name: string; View: (props: WidgetProps<T>) => ReactNode }) {
  const [result, setResult] = useState<ToolResult | null>(null);
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const { app, error } = useApp({
    appInfo: { name, version: "0.1.0" },
    capabilities: {},
    // Registered before connecting, so the first result can't be missed.
    onAppCreated: (created) => {
      created.ontoolinput = (input) => setArgs(input.arguments ?? {});
      created.ontoolresult = (value) => setResult(value as ToolResult);
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <p className="error" role="alert">Could not connect to the app: {error.message}</p>;
  if (!app || !result) return <p className="muted" role="status">Loading…</p>;
  if (result.isError || !result.structuredContent) return <p className="error" role="alert">{textOf(result) || "No data to show."}</p>;
  return <View app={app} data={result.structuredContent as T} args={args} />;
}

export function mount<T>(name: string, View: (props: WidgetProps<T>) => ReactNode): void {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Widget name={name} View={View} />
    </StrictMode>,
  );
}
