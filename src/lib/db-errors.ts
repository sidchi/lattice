/**
 * True for a unique-constraint violation (Prisma's P2002). Checked by code rather than by
 * `instanceof Prisma.PrismaClientKnownRequestError` so it also matches errors that surface
 * through interactive transactions and driver adapters, on SQLite and Postgres alike.
 */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002"
  );
}
