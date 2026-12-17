import type { Client } from "pg";

/**
 * describe_schema: the tables, their columns and their keys, read live from
 * Postgres's own catalog, so it can never drift from the migrations. Plus how
 * many rows the CALLER's company has in each table.
 *
 * The list of tables is fixed here. The model can't name a table, so it can't
 * ask about the migration runner's bookkeeping or anything else.
 */
const TABLES = [
  { name: "categories", schema: "public", purpose: "Product categories (Tea, Rice, Cleaning, ...). One row per category per company." },
  { name: "customers", schema: "public", purpose: "The shops a company sells to: name, email and city, stored once per customer." },
  { name: "products", schema: "public", purpose: "The catalog: each product's category and today's list price." },
  { name: "orders", schema: "public", purpose: "One row per order: its number, customer and date." },
  {
    name: "order_items",
    schema: "public",
    purpose: "The lines of each order: product, quantity and the unit price actually paid (a copy kept on purpose, so old orders never change).",
  },
  {
    name: "flat_sales",
    schema: "staging",
    purpose: "The original spreadsheet, kept unnormalized to compare against: one row per order line, customer and product details repeated on every row.",
  },
] as const;

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
}

export interface TableInfo {
  table: string;
  purpose: string;
  rowsForYourCompany: number;
  columns: ColumnInfo[];
  primaryKey: string[];
  foreignKeys: { columns: string[]; references: string }[];
  unique: string[][];
  checks: string[];
}

export async function describeSchema(db: Client, orgId: string): Promise<TableInfo[]> {
  const qualified = TABLES.map((t) => `${t.schema}.${t.name}`);

  const columns = await db.query<{ tbl: string; name: string; type: string; nullable: boolean }>(
    `SELECT table_schema || '.' || table_name AS tbl, column_name AS name, data_type AS type, is_nullable = 'YES' AS nullable
     FROM information_schema.columns
     WHERE table_schema || '.' || table_name = ANY($1::text[])
     ORDER BY tbl, ordinal_position`,
    [qualified],
  );

  // pg_constraint: p = primary key, f = foreign key, u = unique, c = check.
  // regclass::text drops "public." from public tables, so it is added back.
  const constraints = await db.query<{ tbl: string; kind: string; columns: string[]; definition: string }>(
    `SELECT n.nspname || '.' || t.relname AS tbl,
            c.contype AS kind,
            ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, i)
                  JOIN pg_attribute AS a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                  ORDER BY k.i)::text[] AS columns,
            pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint AS c
     JOIN pg_class AS t ON t.oid = c.conrelid
     JOIN pg_namespace AS n ON n.oid = t.relnamespace
     WHERE n.nspname || '.' || t.relname = ANY($1::text[])
     ORDER BY tbl, c.contype, c.conname`,
    [qualified],
  );

  const tables: TableInfo[] = [];
  for (const t of TABLES) {
    const key = `${t.schema}.${t.name}`;
    // The table name comes from the fixed list above, never from input, so
    // putting it in the SQL text is safe. The company is still a parameter.
    const count = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${key} WHERE org_id = $1`, [orgId]);
    const mine = constraints.rows.filter((c) => c.tbl === key);
    tables.push({
      table: t.schema === "public" ? t.name : key,
      purpose: t.purpose,
      rowsForYourCompany: count.rows[0]?.n ?? 0,
      columns: columns.rows.filter((c) => c.tbl === key).map(({ name, type, nullable }) => ({ name, type, nullable })),
      primaryKey: mine.find((c) => c.kind === "p")?.columns ?? [],
      foreignKeys: mine
        .filter((c) => c.kind === "f")
        .map((c) => ({ columns: c.columns, references: c.definition.replace(/^FOREIGN KEY \([^)]*\) /, "") })),
      unique: mine.filter((c) => c.kind === "u").map((c) => c.columns),
      checks: mine.filter((c) => c.kind === "c").map((c) => c.definition),
    });
  }
  return tables;
}
