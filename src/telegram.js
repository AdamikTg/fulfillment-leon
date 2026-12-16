import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import { operatorRouter } from './operator.js';
import { historyRouter } from './chat-history.js';
import { pickupBotRouter } from './pickup.js';
import { transaction } from './database.js';
import { MAX_COMMAND, OWNER, STAFF, parseCommand, parseOrder } from '../telegram/command.mjs';

const groupId = value => typeof value === 'string' && /^-[1-9]\d{0,14}$/.test(value);
const messageId = value => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value);

export function mountTelegram(app, getDatabase) {
  const router = express.Router();
  app.use('/api/telegram', router);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const secret = process.env.TELEGRAM_INTAKE_SECRET;
    if (!secret || secret.length < 32) return res.sendStatus(503);
    const expected = Buffer.from('Bearer ' + secret);
    const provided = Buffer.from(req.get('Authorization') ?? '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return res.sendStatus(401);
    next();
  });
  router.use('/pickups', pickupBotRouter(getDatabase));
  router.use('/operator',operatorRouter(getDatabase));
  router.use('/history',historyRouter(getDatabase));
  router.use(express.json({limit: '24kb'}));

  router.get('/status', async (_req, res) => {
    const pool = await getDatabase();
    const { rows: [state] } = await pool.query(`
      SELECT chat_id,title,revision,
        (SELECT COUNT(*)::int FROM telegram_requests
         WHERE received_at >= (date_trunc('day',now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow'))
          AS accepted
      FROM telegram_group WHERE singleton`);
    res.json(state);
  });

  router.post('/group', async (req, res) => {
    const { chatId, title, senderId, date } = req.body ?? {};
    if (!groupId(chatId) || typeof title !== 'string' || title.length > 255 ||
        !Number.isSafeInteger(date) || date <= 0) return res.sendStatus(400);
    const pool = await getDatabase();
    const result = await transaction(pool, async client => {
      const { rows: [state] } = await client.query('SELECT chat_id,reset_at FROM telegram_group WHERE singleton FOR UPDATE');
      if (state.chat_id === chatId) return true;
      if (state.chat_id || senderId !== OWNER || date <= Number(state.reset_at)) return false;
      await client.query('UPDATE telegram_group SET chat_id=$1,title=$2,revision=revision+1 WHERE singleton', [chatId, title]);
      return true;
    });
    res.json({ allowed: result });
  });

  router.post('/reset', async (req, res) => {
    const { senderId, revision } = req.body ?? {};
    if (senderId !== OWNER) return res.sendStatus(403);
    if (!Number.isInteger(revision) || revision < 0) return res.sendStatus(400);
    const pool = await getDatabase();
    const result = await transaction(pool, async client => {
      const { rows: [state] } = await client.query('SELECT chat_id,revision FROM telegram_group WHERE singleton FOR UPDATE');
      if (state.revision !== revision || !state.chat_id) return null;
      await client.query(`
        UPDATE telegram_group SET chat_id=NULL,title=NULL,revision=revision+1,
          reset_at=floor(extract(epoch FROM clock_timestamp())) WHERE singleton`);
      return state;
    });
    if (!result) return res.sendStatus(409);
    res.json({ chatId: result.chat_id });
  });

  router.post('/requests', async (req, res) => {
    const { chatId, senderId, messageId: id, order, original } = req.body ?? {};
    if (senderId !== OWNER && senderId !== STAFF) return res.sendStatus(403);
    if (!groupId(chatId) || !messageId(id) || typeof original !== 'string' || original.length > MAX_COMMAND) return res.sendStatus(400);
    const addressing = /^\/schet@([A-Za-z0-9_]+)/i.exec(original);
    const command = parseCommand(original, addressing?.[1]);
    const parsed = command?.name === 'schet' && parseOrder(command.args).order;
    if (!parsed || !order || Object.keys(parsed).some(key => parsed[key] !== order[key])) return res.sendStatus(400);
    const pool = await getDatabase();
    const result = await transaction(pool, async client => {
      const { rows: [state] } = await client.query('SELECT chat_id FROM telegram_group WHERE singleton FOR SHARE');
      if (state.chat_id !== chatId) return null;
      const { rowCount } = await client.query(`
        INSERT INTO telegram_requests (chat_id,message_id,sender_id,client,service,quantity,price,original_text)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (chat_id,message_id) DO NOTHING`,
      [chatId,id,senderId,parsed.client,parsed.service,parsed.quantity,parsed.price,original]);
      return { duplicate: rowCount === 0 };
    });
    if (!result) return res.sendStatus(403);
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  router.use((_req, res) => res.sendStatus(404));
}
