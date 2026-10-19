import { defineConfig } from 'prisma/config';
import { benchmarkDatabaseUrl } from './config.js';

export default defineConfig({
  schema: '../prisma/schema.prisma',
  migrations: { path: '../prisma/migrations' },
  datasource: { url: benchmarkDatabaseUrl },
});
