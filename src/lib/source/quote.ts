/** An identifier, quoted so that any name a file can hold survives. */
export function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * A string literal, quoted by doubling.
 *
 * For fixed text, for the address of our own extension, and for what a file
 * brings to the statement that creates the view: its name, the fields inside
 * its columns, and what separates its cells. That one is DDL, which the engine
 * will not prepare, so `CREATE VIEW ... read_parquet(?)` is refused outright.
 * The separator also goes into the SELECT in `countKinds`, which looks for it
 * inside the cells. Every other value is bound.
 */
export function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
