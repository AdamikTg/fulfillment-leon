import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { migrateDatabase, openDatabase } from '../src/database.js';
import { mountTelegram } from '../src/telegram.js';
import { OWNER, STAFF } from './command.mjs';

test('PostgreSQL: авторизация, обособленная заявка, несколько групп, дубликат и отдельный сброс', {
  skip: !process.env.TELEGRAM_TEST_DATABASE_URL,
}, async () => {
  const url = new URL(process.env.TELEGRAM_TEST_DATABASE_URL);
  assert.match(url.hostname, /^(?:localhost|127\.0\.0\.1)$/);
  assert.match(url.pathname, /^\/telegram_test_[\w]+$/);
  const pool = openDatabase({ DATABASE_URL: url.href });
  process.env.TELEGRAM_INTAKE_SECRET = randomBytes(32).toString('hex');
  const app = express();
  mountTelegram(app, async () => pool);
  let server;
  try {
    await migrateDatabase(pool);
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const request = (path, body, authorized = true) => fetch('http://127.0.0.1:' + server.address().port + '/api/telegram' + path, {
      headers: { Authorization: 'Bearer ' + (authorized ? process.env.TELEGRAM_INTAKE_SECRET : 'bad'), 'Content-Type': 'application/json' },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
    const date = Math.floor(Date.now() / 1000);
    const group = { chatId: '-555', senderId: OWNER, title: 'Тестовая группа', date };
    const payload = {
      chatId: group.chatId, senderId: STAFF, messageId: '51', original: '/schet ООО Пример; тестовая упаковка; 2; 20,50',
      order: { client: 'ООО Пример', service: 'тестовая упаковка', quantity: '2', price: '20.50' },
    };
    assert.equal((await request('/status', undefined, false)).status, 401);
    assert.equal((await request('/group', { ...group, senderId: STAFF }).then(res => res.json())).allowed, false);
    assert.equal((await request('/requests', payload)).status, 403);
    assert.equal((await request('/group', group).then(res => res.json())).allowed, true);
    assert.deepEqual(await request('/group', { ...group, chatId: '-556' }).then(res => res.json()),{allowed:true,primary:false,isPrimary:false});
    assert.equal((await request('/status').then(res=>res.json())).connected,2);
    assert.equal((await request('/requests', { ...payload, senderId: '333' })).status, 403);
    assert.equal((await request('/requests', { ...payload, order: { ...payload.order, price: '1' } })).status, 400);
    const simultaneous = await Promise.all([request('/requests', payload), request('/requests', payload)]);
    assert.deepEqual(simultaneous.map(res => res.status).sort(), [200, 201]);
    const stored = await pool.query('SELECT price, original_text FROM telegram_requests');
    assert.deepEqual(stored.rows, [{ price: '20.50', original_text: payload.original }]);
    assert.equal((await pool.query('SELECT id FROM documents')).rowCount, 0);
    const state = await request('/status').then(res => res.json());
    assert.equal(state.accepted, 1);
    assert.equal((await request('/reset', { senderId: STAFF, revision: state.revision })).status, 403);
    assert.equal((await request('/reset', { senderId: OWNER, revision: state.revision })).status, 200);
    assert.equal((await request('/reset', { senderId: OWNER, revision: state.revision })).status, 409);
    assert.equal((await request('/group', group).then(res => res.json())).allowed, false);
    assert.equal((await request('/requests', payload)).status, 403);
    assert.equal((await request('/status').then(res => res.json())).accepted, 1);
    assert.equal((await request('/status').then(res => res.json())).connected, 1);
    assert.equal((await request('/group-state',{chatId:'-556'}).then(res=>res.json())).active,true);
  } finally {
    await new Promise(resolve => server ? server.close(resolve) : resolve());
    await pool.end();
  }
});
