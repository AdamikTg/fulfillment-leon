import { readFile, readdir } from 'node:fs/promises';
import { openDatabase } from '../src/database.js';

const client=openDatabase();
try {
  const directory=new URL('../drizzle/',import.meta.url);
  await client.execute('CREATE TABLE IF NOT EXISTS applied (file TEXT PRIMARY KEY)');
  const files=(await readdir(directory)).filter(name=>name.endsWith('.sql')).sort();
  for(const file of files) {
    const applied=await client.execute({sql:'SELECT file FROM applied WHERE file=?',args:[file]});
    if(applied.rows.length) continue;
    const sql=await readFile(new URL(file,directory),'utf8');
    const statements=sql.split('--> statement-breakpoint').map(statement=>statement.trim()).filter(Boolean);
    await client.batch([...statements,{sql:'INSERT INTO applied VALUES (?)',args:[file]}],'write');
    console.log('Применена миграция '+file);
  }
} finally {
  client.close();
}
