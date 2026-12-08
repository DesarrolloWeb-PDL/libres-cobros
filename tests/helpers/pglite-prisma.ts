/**
 * Real-Postgres integration harness for constraint-sensitive tests.
 *
 * WHY THIS EXISTS
 *
 * Mocked Prisma cannot prove that a database constraint rejects a duplicate
 * insert — a mock answers whatever the test tells it to. Specs TIC-5/CAN-4
 * (design D3) state that the `@@unique([token, kind])` constraint is THE
 * arbiter, so the tests that defend that claim must run against a real
 * PostgreSQL engine with the repo's real migrations applied.
 *
 * HOW IT WORKS
 *
 *   1. Start an in-memory `PGlite` (real Postgres compiled to WASM).
 *   2. Apply every `<migration-folder>/migration.sql` in lexicographic
 *      (= chronological) order — the same order `prisma migrate` uses.
 *   3. Expose it over TCP with `PGLiteSocketServer` on an ephemeral port
 *      (port 0; the OS assigns a free one).
 *   4. Connect a real `PrismaClient` (`@prisma/adapter-pg`) to that socket.
 *
 * The app code under test then talks to genuine Postgres through genuine
 * Prisma — unique violations surface as genuine `P2002` errors.
 *
 * CONCURRENCY CAVEAT (be honest with yourself before asserting "simultaneous")
 *
 * PGlite is a SINGLE Postgres backend. `PGLiteSocketServer` multiplexes
 * several TCP connections over it and its query queue serializes messages,
 * giving a handler affinity while a transaction is open — so interleaved
 * transactions from two connections are queued, not corrupted. That proves
 * outcome semantics (exactly one insert commits; the other fails on the
 * constraint) but NOT literal multi-process simultaneity, which needs a
 * multi-connection server. Keep the Prisma pool small (`max` below) so the
 * client never assumes parallel backends.
 *
 * USAGE (see `tests/integration/eventos-redemption.test.ts`)
 *
 *   const harness = await startPostgresHarness();
 *   process.env.DATABASE_URL = harness.connectionString; // before @/lib/db first use
 *   ... tests ...
 *   await harness.stop();
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

export interface PostgresHarness {
  /** A real PrismaClient bound to the harness — use it for seed/assertions. */
  prisma: PrismaClient;
  /** The wire URL; assign to `process.env.DATABASE_URL` before using `@/lib/db`. */
  connectionString: string;
  /** Disconnect Prisma, stop the socket server, close PGlite. Idempotent-ish. */
  stop(): Promise<void>;
}

/** Migration SQL files in the order Prisma applies them (timestamped folders). */
function migrationSqlFiles(migrationsDir: string): string[] {
  return readdirSync(migrationsDir)
    .filter((name) => {
      try {
        return statSync(path.join(migrationsDir, name)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort()
    .map((name) => path.join(migrationsDir, name, 'migration.sql'))
    .filter((file) => existsSync(file));
}

export interface PostgresHarnessOptions {
  /** Defaults to `<cwd>/prisma/migrations`. */
  migrationsDir?: string;
}

export async function startPostgresHarness(
  options: PostgresHarnessOptions = {}
): Promise<PostgresHarness> {
  const db = await PGlite.create();

  const migrationsDir = options.migrationsDir ?? path.join(process.cwd(), 'prisma', 'migrations');
  const files = migrationSqlFiles(migrationsDir);
  if (files.length === 0) {
    throw new Error(`No migration.sql files found under ${migrationsDir}`);
  }
  for (const file of files) {
    await db.exec(readFileSync(file, 'utf8'));
  }

  const server = new PGLiteSocketServer({
    db,
    host: '127.0.0.1',
    port: 0, // ephemeral: never clashes with a real local Postgres
    maxConnections: 8,
  });
  await server.start();

  // After `start()` resolves the port is the OS-assigned one (port 0 resolved).
  const [host, port] = server.getServerConn().split(':');
  const connectionString = `postgresql://postgres:postgres@${host}:${port}/postgres`;

  // Small pool on purpose: PGlite is one backend, so parallel connections
  // buy nothing and would only invite interleaved-transaction surprises.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 4 }),
  });

  return {
    prisma,
    connectionString,
    stop: async () => {
      await prisma.$disconnect();
      await server.stop();
      await db.close();
    },
  };
}
