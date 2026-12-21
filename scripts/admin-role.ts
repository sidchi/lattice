/**
 * Grants or revokes the admin role.
 *
 *   npm run admin -- grant you@example.com
 *   npm run admin -- revoke you@example.com
 *
 * The user must have signed in once. Uses DATABASE_URL, like the app.
 */
import { setUserRole } from "../src/lib/admin/roles";
import { createPrismaClient } from "../src/lib/db";
import { parseServerEnv } from "../src/lib/env";

const [command, email] = process.argv.slice(2);

async function main(): Promise<void> {
  if ((command !== "grant" && command !== "revoke") || !email) {
    console.error("Usage: npm run admin -- <grant|revoke> <email>");
    process.exitCode = 2;
    return;
  }
  const prisma = createPrismaClient(parseServerEnv(process.env).DATABASE_URL);
  try {
    const result = await setUserRole(prisma, email, command === "grant" ? "ADMIN" : "USER");
    if (!result.ok) {
      console.error(`No user with the email ${email}: they need to sign in once first.`);
      process.exitCode = 1;
    } else {
      process.stdout.write(
        result.changed
          ? `${email} is now ${command === "grant" ? "an admin" : "a regular user"}.\n`
          : `${email} already was; nothing changed.\n`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
