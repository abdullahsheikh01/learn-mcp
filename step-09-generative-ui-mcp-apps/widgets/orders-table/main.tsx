import { useState } from "react";
import { callTool, messageOf, money, mount, type WidgetProps } from "../shared/widget";

interface Order {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
}
interface Page {
  orders: Order[];
  next_cursor: string | null;
}

function OrdersTable({ app, data, args }: WidgetProps<Page>) {
  // One page at a time, so the frame stays short.
  const [page, setPage] = useState<Page>(data);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function show(cursor: string | undefined) {
    setBusy(true);
    setError("");
    try {
      // Same filters as the model's call. The server re-checks the caller's company.
      setPage(await callTool<Page>(app, "list_orders", { ...args, limit: 10, cursor }));
    } catch (e) {
      setError(messageOf(e));
    }
    setBusy(false);
  }

  if (page.orders.length === 0) return <p>No orders match.</p>;
  return (
    <main>
      <div className="scroll">
        <table>
          <caption className="muted">Orders, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col">City</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {page.orders.map((o) => (
              <tr key={o.order_no}>
                <td>{o.order_no}</td>
                <td>{o.order_date}</td>
                <td>{o.customer}</td>
                <td>{o.city}</td>
                <td className="num">{o.units}</td>
                <td className="num">{money(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <p>
        <button type="button" disabled={busy || !page.next_cursor} onClick={() => show(page.next_cursor ?? undefined)}>
          {busy ? "Loading…" : page.next_cursor ? "Next page" : "Last page"}
        </button>{" "}
        {page !== data && (
          <button type="button" disabled={busy} onClick={() => setPage(data)}>
            Back to start
          </button>
        )}
      </p>
    </main>
  );
}

mount("orders-table", OrdersTable);
