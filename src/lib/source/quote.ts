/** An identifier, quoted so that any name a file can hold survives. */
export function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * A string literal, quoted by doubling.
 *
 * For fixed text, for the address of our own extension, and for what a file
 * calls itself and the fields inside its columns in the statement that creates
 * the view. That one is DDL, which the engine will not prepare, so `CREATE VIEW
 * ... read_csv_auto(?)` is refused outright. Everything that can bind, binds.
 */
export function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
