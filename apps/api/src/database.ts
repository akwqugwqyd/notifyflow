import { PrismaPg } from '@prisma/adapter-pg';
import { readDatabaseUrl } from './config.js';
import { PrismaClient } from './generated/prisma/client.js';

export function createDatabase(connectionString: string) {
  const adapter = new PrismaPg({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  return new PrismaClient({ adapter });
}

let database: PrismaClient | undefined;

// Importing the app does not open connections. Server startup verifies the DB.
export function getDatabase() {
  database ??= createDatabase(readDatabaseUrl());
  return database;
}

export async function disconnectDatabase() {
  const current = database;
  database = undefined;
  await current?.$disconnect();
}
