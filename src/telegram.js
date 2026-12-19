import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import { operatorRouter } from './operator.js';
import { historyRouter } from './chat-history.js';
import { pickupBotRouter } from './pickup.js';
import { transaction } from './database.js';
import { MODEL } from './clodex-haiku.mjs';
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

  // Configuration check only; never calls Clodex or forwards Telegram data.
  router.get('/ai/config', (_req, res) => {
    res.json({
      model: MODEL,
      configured: Boolean(process.env.CLODEX_API_KEY?.trim()),
      automatic: false,
    });
  });

  router.get('/status', async (_req, res) => {
    const pool = await getDatabase();
    const { rows: [state] } = await pool.query(`
      SELECT chat_id,title,revision,
        (SELECT COUNT(*)::int FROM telegram_connected_groups WHERE active) AS connected,
        COALESCE((SELECT json_agg(g) FROM (SELECT chat_id::text,title FROM telegram_connected_groups WHERE active ORDER BY event_at DESC,chat_id DESC LIMIT 8) g),'[]'::json) AS groups,
        (SELECT COUNT(*)::int FROM telegram_requests
         WHERE received_at >= (date_trunc('day',now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow'))
          AS accepted
      FROM telegram_group WHERE singleton`);
    res.json(state);
  });

  router.post('/group-state', async (req,res)=>{
    const {chatId}=req.body ?? {};
    if (!groupId(chatId)) return res.sendStatus(400);
    const {rows:[row]}=await (await getDatabase()).query(
      'SELECT active FROM telegram_connected_groups WHERE chat_id=$1',[chatId]);
    res.json({active:row?.active===true});
  });

  router.post('/group', async (req, res) => {
    const { chatId, title, senderId, date } = req.body ?? {};
    if (!groupId(chatId) || typeof title !== 'string' || title.length > 255 ||
        !Number.isSafeInteger(date) || date <= 0) return res.sendStatus(400);
    const result = await transaction(await getDatabase(), async client => {
      const { rows: [state] } = await client.query('SELECT chat_id,reset_at FROM telegram_group WHERE singleton FOR UPDATE');
      const { rows: [group] } = await client.query('SELECT active,event_at FROM telegram_connected_groups WHERE chat_id=$1',[chatId]);
      if (group?.active) return { allowed:true, primary:state.chat_id===chatId };
      if (senderId !== OWNER || date <= Number(state.reset_at) || (group && date <= Number(group.event_at))) {
        return {allowed:false};
      }
      await client.query(`
        INSERT INTO telegram_connected_groups(chat_id,title,event_at) VALUES ($1,$2,$3)
        ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title,active=true,event_at=EXCLUDED.event_at`,
      [chatId,title,date]);
      if (!state.chat_id) await client.query('UPDATE telegram_group SET chat_id=$1,title=$2,revision=revision+1 WHERE singleton',[chatId,title]);
      return {allowed:true,primary:!state.chat_id || state.chat_id===chatId};
    });
    // Older installed bot versions send a full welcome for primary !== false.
    // Send all approved joins through registration instead; the actual primary
    // stays in telegram_group and remains visible through /status.
    // `allowed` here means allowed to stay, not authorized for customer data.
    // Older polling bots leave immediately on allowed=false. An unapproved
    // group is not registered, remains inactive, and cannot use business APIs.
    res.json(result.allowed ? {allowed:true,primary:false,isPrimary:result.primary} :
      {allowed:true,primary:false,pending:true});
  });

  router.post('/group-left',async(req,res)=>{
    const {chatId,date}=req.body ?? {};
    if (!groupId(chatId) || !Number.isSafeInteger(date) || date<=0) return res.sendStatus(400);
    await transaction(await getDatabase(),async client=>{
      await client.query('SELECT chat_id FROM telegram_group WHERE singleton FOR UPDATE');
      const {rowCount}=await client.query(
        'UPDATE telegram_connected_groups SET active=false,event_at=$2 WHERE chat_id=$1 AND event_at<=$2',[chatId,date]);
      if (rowCount) await client.query(
        "UPDATE telegram_group SET chat_id=NULL,title=NULL,revision=revision+1 WHERE singleton AND chat_id=$1",[chatId]);
    });
    res.json({ok:true});
  });

  router.post('/group-pickups',async(req,res)=>{
    const {chatId,number=null}=req.body ?? {};
    if (!groupId(chatId) || (number!==null && !messageId(number))) return res.sendStatus(400);
    const pool=await getDatabase();
    const result=await transaction(pool,async client=>{
      const {rows:[binding]}=await client.query(`
        SELECT h.client_id FROM telegram_connected_groups g JOIN pickup_history_chats h USING(chat_id)
        WHERE g.chat_id=$1 AND g.active AND h.consent='ready' AND h.client_id IS NOT NULL FOR SHARE OF g,h`,[chatId]);
      if (!binding) return { linked:false };
      const {rows}=await client.query(`
        SELECT p.number,p.quantity::text,p.unit,
          COALESCE(last.stage,CASE WHEN p.collected IS NULL THEN 0 ELSE 1 END) AS stage,
          received.data->>'quantity' AS received,shipped.data->>'loadedQuantity' AS loaded
        FROM pickups p
        LEFT JOIN LATERAL (SELECT max(stage) AS stage FROM pickup_stages WHERE pickup_id=p.id) last ON true
        LEFT JOIN pickup_stages received ON received.pickup_id=p.id AND received.stage=2
        LEFT JOIN pickup_stages shipped ON shipped.pickup_id=p.id AND shipped.stage=4
        WHERE p.client_id=$1 AND p.number IS NOT NULL AND ($2::bigint IS NULL OR p.number=$2)
        ORDER BY p.number DESC LIMIT 5`,[binding.client_id,number]);
      return { linked:true, orders:rows };
    });
    res.json(result);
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
      await client.query('UPDATE telegram_connected_groups SET active=false,event_at=floor(extract(epoch FROM clock_timestamp())) WHERE chat_id=$1',[state.chat_id]);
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
      const { rows: [group] } = await client.query('SELECT active FROM telegram_connected_groups WHERE chat_id=$1 FOR SHARE',[chatId]);
      if (!group?.active) return null;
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
