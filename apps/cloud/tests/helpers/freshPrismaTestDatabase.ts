import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { PrismaClient } from "@prisma/client";

const exec = promisify(execFile);
const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");

export async function freshPrismaTestDatabase(databaseUrl: string): Promise<PrismaClient> {
  const url = new URL(databaseUrl);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      || !/^\/planloop_test$|^\/planloop_m2c_test_[a-z0-9_]+$/u.test(url.pathname)) {
    throw new Error("A local disposable PlanLoop test database is required");
  }

  // Leave the database in the disposable cluster until teardown. This
  // preserves the same immutable rows and triggers as a real deployment.
  const name = "planloop_m2c_test_" + randomUUID().replaceAll("-", "");
  const admin = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    await admin.$executeRawUnsafe('CREATE DATABASE "' + name + '"');
  } finally {
    await admin.$disconnect();
  }
  url.pathname = "/" + name;
  const childUrl = url.toString();
  await exec(process.execPath, [prismaCli, "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: childUrl, TEST_DATABASE_URL: childUrl },
    timeout: 15_000,
  });
  return new PrismaClient({ datasources: { db: { url: childUrl } } });
}
