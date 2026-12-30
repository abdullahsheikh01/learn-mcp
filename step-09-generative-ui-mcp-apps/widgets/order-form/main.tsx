import { useState, type FormEvent } from "react";
import { callTool, messageOf, money, mount, type WidgetProps } from "../shared/widget";

interface Catalog {
  customers: { name: string; email: string }[];
  products: { name: string; list_price: number }[];
}
interface Created {
  order_no: string;
  customer: string;
  total: number;
}

function OrderForm({ app, data }: WidgetProps<Catalog>) {
  const [email, setEmail] = useState("");
  const [lines, setLines] = useState([{ id: 0, product: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<Created | null>(null);

  const change = (id: number, patch: { product?: string; quantity?: number }) =>
    setLines(lines.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const price = new Map(data.products.map((p) => [p.name, p.list_price]));
  const estimate = lines.reduce((sum, l) => sum + (price.get(l.product) ?? 0) * l.quantity, 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // Locked while sending: two calls would make two orders.
    setBusy(true);
    setError("");
    try {
      const order = await callTool<Created>(app, "create_order", {
        customer_email: email,
        lines: lines.map(({ product, quantity }) => ({ product, quantity })),
      });
      setCreated(order);
      // Tell the model, so it doesn't create the same order again. Not every host supports this.
      await app
        .updateModelContext({ content: [{ type: "text", text: `The user created order ${order.order_no} in the order form. Don't create it again.` }] })
        .catch(() => {});
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  }

  if (created) {
    return (
      <p role="status">
        Order <strong>{created.order_no}</strong> created for {created.customer}. Total {money(created.total)}.
      </p>
    );
  }

  return (
    <form onSubmit={submit}>
      <label>
        Customer
        <select required value={email} onChange={(e) => setEmail(e.target.value)}>
          <option value="">Choose a customer</option>
          {data.customers.map((c) => (
            <option key={c.email} value={c.email}>{`${c.name} (${c.email})`}</option>
          ))}
        </select>
      </label>
      {lines.map((line) => (
        <div className="line" key={line.id}>
          <label>
            Product
            <select required value={line.product} onChange={(e) => change(line.id, { product: e.target.value })}>
              <option value="">Choose a product</option>
              {data.products.map((p) => (
                <option key={p.name} value={p.name} disabled={lines.some((l) => l.id !== line.id && l.product === p.name)}>
                  {`${p.name} (${money(p.list_price)})`}
                </option>
              ))}
            </select>
          </label>
          <label>
            Quantity
            <input type="number" required min={1} max={10000} step={1} value={line.quantity || ""} onChange={(e) => change(line.id, { quantity: Number(e.target.value) })} />
          </label>
          <label>
            <button type="button" disabled={lines.length === 1} onClick={() => setLines(lines.filter((l) => l.id !== line.id))}>
              Remove
            </button>
          </label>
        </div>
      ))}
      <p>
        <button type="button" disabled={lines.length >= 50} onClick={() => setLines([...lines, { id: Math.max(...lines.map((l) => l.id)) + 1, product: "", quantity: 1 }])}>
          Add product
        </button>
      </p>
      <p className="muted">Estimated total at list price: {money(estimate)}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? "Creating…" : "Create order"}</button>
    </form>
  );
}

mount("order-form", OrderForm);
