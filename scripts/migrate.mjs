import { migrateDatabase, openDatabase } from '../src/database.js';

const pool=openDatabase();
try {
  await migrateDatabase(pool);
  console.log('Схема PostgreSQL готова.');
} finally {
  await pool.end();
}
