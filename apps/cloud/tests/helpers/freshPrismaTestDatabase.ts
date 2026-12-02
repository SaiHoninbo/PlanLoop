import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const exec = promisify(execFile);
const cloudPackageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export async function runPrismaMigrateDeploy(databaseUrl: string, timeout = 15_000): Promise<void> {
  const npmExecPath = process.env.npm_execpath;
  const command = npmExecPath ? process.execPath : process.platform === "win32" ? "npm.cmd" : "npm";
  const args = npmExecPath
    ? [npmExecPath, "--prefix", cloudPackageDirectory, "run", "prisma:migrate:deploy"]
    : ["--prefix", cloudPackageDirectory, "run", "prisma:migrate:deploy"];
  await exec(command, args, {
    env: { ...process.env, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl },
    timeout,
  });
}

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
  await runPrismaMigrateDeploy(childUrl);
  return new PrismaClient({ datasources: { db: { url: childUrl } } });
}
