import { money, mount, type WidgetProps } from "../shared/widget";

interface Summary {
  group_by: "month" | "product" | "customer";
  totals: { orders: number; revenue: number; average_order_value: number };
  rows: Record<string, string | number | null>[];
}

const ROW = 26;
const LABEL = 150;
const BAR = 260;

function SalesChart({ data }: WidgetProps<Summary>) {
  const { group_by, totals, rows } = data;
  const bars = rows.map((r) => ({ label: String(r[group_by] ?? ""), value: Number(r.revenue ?? 0) }));
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <main>
      <p>
        <strong>{money(totals.revenue)}</strong> revenue · {totals.orders} orders · average {money(totals.average_order_value)}
      </p>
      {bars.length === 0 ? (
        <p>No sales in this period.</p>
      ) : (
        // Every bar carries its name and number as text, so colour is never the only signal.
        <svg viewBox={`0 0 ${LABEL + BAR + 90} ${bars.length * ROW}`} width="100%" role="img" aria-label={`Revenue by ${group_by}`}>
          {bars.map((b, i) => (
            <g key={b.label} transform={`translate(0 ${i * ROW})`}>
              <title>{`${b.label}: ${money(b.value)}`}</title>
              <text x="0" y="16">{b.label.length > 22 ? `${b.label.slice(0, 21)}…` : b.label}</text>
              <rect className="bar" x={LABEL} y="4" height="16" width={(b.value / max) * BAR} rx="3" />
              <text x={LABEL + (b.value / max) * BAR + 6} y="16">{money(b.value)}</text>
            </g>
          ))}
        </svg>
      )}
    </main>
  );
}

mount("sales-chart", SalesChart);
