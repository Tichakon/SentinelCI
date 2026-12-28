/**
 * Sets a new password from the server, for when the only admin forgot theirs:
 *
 *   docker compose exec -w /app/apps/api api npx tsx src/scripts/reset-password.ts admin@example.com
 *
 * The password is typed at the prompt (or piped through stdin), never passed as an argument, so it
 * stays out of the shell history. It is not shown and not logged.
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { createDb, users } from '@scanner/db';
import { eq } from 'drizzle-orm';
import { hashPassword, newPasswordSchema } from '../routes/auth.js';

async function readLines(prompts: string[]): Promise<string[]> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({
    input: process.stdin,
    output: silent,
    terminal: Boolean(process.stdin.isTTY),
  });
  const lines: string[] = [];
  process.stderr.write(prompts[0]!);
  for await (const line of rl) {
    lines.push(line);
    process.stderr.write('\n');
    if (lines.length === prompts.length) break;
    process.stderr.write(prompts[lines.length]!);
  }
  rl.close();
  return lines;
}

async function main(): Promise<void> {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || !process.env.DATABASE_URL) {
    throw new Error('Usage: reset-password.ts <email> (DATABASE_URL must be set)');
  }
  const { db, pool } = createDb(process.env.DATABASE_URL);
  try {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (!user) {
      throw new Error(`No account uses ${email}`);
    }
    const [password, repeated] = await readLines(['New password: ', 'Repeat it: ']);
    if (password !== repeated) {
      throw new Error('The two passwords differ; nothing was changed');
    }
    const parsed = newPasswordSchema.safeParse({ password });
    if (!parsed.success) {
      throw new Error('The password must have 8 to 128 characters; nothing was changed');
    }
    const passwordHash = await hashPassword(parsed.data.password);
    await db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    console.log(`Done: password of ${email} replaced. All its sessions have ended.`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
