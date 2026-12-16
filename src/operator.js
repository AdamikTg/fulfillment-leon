import { Router, json } from 'express';
import { OWNER } from '../telegram/command.mjs';
import { advancePickup, collectPickup, hash, idPattern, latestStage, stageHistory, token, uuid, valid, plain } from './pickup.js';
import { transaction } from './database.js';

const target = 'leonpacha01';
const deny = res => res.status(403).json({error:'Действие недоступно.'});
const missing = res => res.status(404).json({error:'Запись не найдена.'});
const page = 'SELECT id,number,client_name,' + latestStage + ' FROM pickups p WHERE number IS NOT NULL';

export function operatorRouter(getDatabase) {
  const router = Router();
  router.use(json({limit:'8kb'}));
  router.use(async (req,res,next) => {
    const {senderId} = req.body ?? {};
    if (!valid(senderId,idPattern)) return deny(res);
    req.pickupDb = await getDatabase();
    req.owner = senderId === OWNER;
    next();
  });

  router.post('/claim',async (req,res) => {
    const {senderId,username,invite} = req.body;
    if (typeof username!=='string' || username.toLowerCase() !== target || !valid(invite,/^[A-Za-z0-9_-]{32}$/)) return deny(res);
    const result = await req.pickupDb.query(`
      UPDATE pickup_operator SET candidate=$1,invite_hash=NULL
      WHERE singleton AND telegram_id IS NULL AND expires>now() AND invite_hash=$2
      RETURNING candidate`,[senderId,hash(invite)]);
    if (!result.rowCount) return deny(res);
    res.json({ok:true});
  });
  router.post('/grant',async (req,res) => {
    if (!req.owner) return deny(res);
    const invite = token();
    const result = await req.pickupDb.query(`
      UPDATE pickup_operator SET candidate=NULL,invite_hash=$1,expires=now()+interval '24 hours'
      WHERE singleton AND telegram_id IS NULL RETURNING singleton`,[hash(invite)]);
    if (!result.rowCount) return res.status(409).json({error:'Рабочий доступ уже выдан.'});
    res.json({invite});
  });
  router.post('/confirm',async (req,res) => {
    if (!req.owner || !valid(req.body.candidate,idPattern) || typeof req.body.accept !== 'boolean') return deny(res);
    const result = await req.pickupDb.query(`
      UPDATE pickup_operator SET telegram_id=CASE WHEN $2 THEN candidate END,candidate=NULL,expires=NULL,invite_hash=NULL
      WHERE singleton AND candidate=$1 AND expires>now() AND telegram_id IS NULL RETURNING telegram_id`,
    [req.body.candidate,req.body.accept]);
    if (!result.rowCount) return missing(res);
    res.json({ok:true});
  });
  router.post('/revoke',async (req,res) => {
    if (!req.owner) return deny(res);
    await req.pickupDb.query('UPDATE pickup_operator SET telegram_id=NULL,candidate=NULL,invite_hash=NULL,expires=NULL WHERE singleton');
    res.json({ok:true});
  });

  router.use(async (req,res,next) => {
    const {rows:[operator]} = await req.pickupDb.query('SELECT telegram_id FROM pickup_operator WHERE singleton');
    const allowed = req.owner || operator?.telegram_id === req.body.senderId;
    if (req.path === '/access') return res.json({allowed,owner:req.owner});
    if (!allowed) return deny(res);
    next();
  });
  router.post('/list',async (req,res) => {
    const {stage,before=null} = req.body;
    if (![0,1,2,3,4].includes(stage) || (before !== null && !valid(before,idPattern))) return res.sendStatus(400);
    const {rows} = await req.pickupDb.query(
      'SELECT * FROM ('+page+') items WHERE stage=$1 AND ($2::bigint IS NULL OR number<$2) ORDER BY number DESC LIMIT 9',[stage,before]);
    res.json({orders:rows.slice(0,8),before:rows.length>8 ? rows[7].number : null});
  });
  router.post('/detail',async (req,res) => {
    if (!valid(req.body.id,uuid)) return missing(res);
    const {rows:[order]} = await req.pickupDb.query(`SELECT id,number,client_name,address,
      collected,quantity,unit,${latestStage},${stageHistory} FROM pickups p WHERE id=$1 AND number IS NOT NULL`,[req.body.id]);
    if (!order) return missing(res);
    res.json({order});
  });
  router.post('/:id/collect',collectPickup);
  router.post('/:id/stage',advancePickup);
  router.post('/clients',async (req,res) => {
    const query = plain(req.body.query,150);
    if (!query) return res.sendStatus(400);
    const {rows} = await req.pickupDb.query(`
      SELECT c.id,c.name,c.inn FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id
      WHERE p.client_id IS NULL AND (position(lower($1) in lower(c.name))>0 OR c.inn=$1)
      ORDER BY c.name,c.id LIMIT 9`,[query]);
    res.json({clients:rows.slice(0,8),more:rows.length>8});
  });
  router.post('/invite',async (req,res) => {
    if (!valid(req.body.clientId,uuid)) return missing(res);
    const name=process.env.PICKUP_BOT_USERNAME;
    if (!valid(name,/^[A-Za-z0-9_]{5,32}$/)) return res.status(503).json({error:'Имя бота не настроено.'});
    const invite=token();
    const issued=await transaction(req.pickupDb,async client => {
      if (!(await client.query('SELECT id FROM clients WHERE id=$1 FOR UPDATE',[req.body.clientId])).rowCount) return false;
      if ((await client.query('SELECT 1 FROM pickup_links WHERE client_id=$1',[req.body.clientId])).rowCount) return false;
      await client.query('DELETE FROM pickup_invites WHERE client_id=$1',[req.body.clientId]);
      await client.query("INSERT INTO pickup_invites VALUES ($1,$2,now()+interval '24 hours')",[hash(invite),req.body.clientId]);
      return true;
    });
    if (!issued) return res.status(409).json({error:'Клиент удалён или уже подключён к Telegram.'});
    res.json({url:'https://t.me/'+name+'?start=p_'+invite});
  });
  return router;
}
