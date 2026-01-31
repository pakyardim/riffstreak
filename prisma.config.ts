import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'libs/db-main/prisma/schema.prisma',
  migrations: {
    path: 'libs/db-main/prisma/migrations',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
