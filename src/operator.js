import { Router, json } from 'express';
import { OWNER } from '../telegram/command.mjs';
import { advancePickup, collectPickup, hash, idPattern, latestStage, stageHistory, token, uuid, valid, plain } from './pickup.js';
import { databaseBinding,transaction } from './database.js';
import { verifyTelegramStaff,telegramStaffVersion } from './auth.js';
import { activeStaff,activeStaffIds,staffRoutes } from './telegram-staff.js';
import { clientHistory,validHistoryPage } from './client-history.js';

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

  staffRoutes(router);
  router.post('/staff-access',async(req,res)=>res.json({allowed:await activeStaff(req.pickupDb,req.body.senderId)}));
  router.post('/staff-ids',async(req,res)=>{
    if(!req.owner)return deny(res);
    res.json({ids:await activeStaffIds(req.pickupDb)});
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

  router.post('/login',async (req,res)=>{
    const {senderId,password}=req.body;
    const env={...process.env,DB:databaseBinding(req.pickupDb)};
    const auth=await verifyTelegramStaff(password,env,senderId);
    if (!auth.version) return res.sendStatus(auth.status);
    await req.pickupDb.query(`INSERT INTO pickup_employee_sessions VALUES ($1,$2,now()+interval '14 days')
      ON CONFLICT (telegram_id) DO UPDATE SET auth_version=excluded.auth_version,expires=excluded.expires`,[senderId,auth.version]);
    res.json({ok:true});
  });
  router.post('/logout',async (req,res)=>{
    await req.pickupDb.query('DELETE FROM pickup_employee_sessions WHERE telegram_id=$1',[req.body.senderId]);
    res.json({ok:true});
  });

  router.use(async (req,res,next) => {
    const {rows:[operator]} = await req.pickupDb.query('SELECT telegram_id FROM pickup_operator WHERE singleton');
    req.canInvite=req.owner || operator?.telegram_id===req.body.senderId;
    const version=req.canInvite?null:await telegramStaffVersion(process.env);
    const assigned=!req.canInvite && await activeStaff(req.pickupDb,req.body.senderId);
    const allowed=req.canInvite || assigned || Boolean(version && (await req.pickupDb.query(
      'SELECT 1 FROM pickup_employee_sessions WHERE telegram_id=$1 AND auth_version=$2 AND expires>now()',
      [req.body.senderId,version])).rowCount);
    if (req.path === '/access') return res.json({allowed,owner:req.owner,canInvite:req.canInvite,employee:allowed&&!req.canInvite&&!assigned,assigned});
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
    const inviteOnly=req.body.inviteOnly===true;
    if (inviteOnly && !req.canInvite) return deny(res);
    const internal=query.match(/^(?:(?:№|#|номер\s+|клиент\s+)\s*)?(\d{1,10})$/iu)?.[1]?.replace(/^0+/,'')||null;
    const {rows} = await req.pickupDb.query(`
      SELECT c.id,c.name,c.inn,c.data::jsonb->>'code' AS code FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id
      WHERE (NOT $2::boolean OR p.client_id IS NULL) AND (
        position(lower($1) in lower(c.name))>0 OR c.inn=$1 OR
        ($3::text IS NOT NULL AND regexp_replace(trim(c.data::jsonb->>'code'), '^0+', '')=$3))
      ORDER BY CASE WHEN $3::text IS NOT NULL AND regexp_replace(trim(c.data::jsonb->>'code'), '^0+', '')=$3 THEN 0
                    WHEN c.inn=$1 THEN 1 ELSE 2 END,c.name,c.id LIMIT 9`,[query,inviteOnly,internal]);
    res.json({clients:rows.slice(0,8),more:rows.length>8});
  });
  router.post('/client-orders',async (req,res)=>{
    const {clientId,before=null}=req.body;
    if (!valid(clientId,uuid) || (before!==null&&!valid(before,idPattern))) return res.sendStatus(400);
    const {rows:[client]}=await req.pickupDb.query('SELECT name FROM clients WHERE id=$1',[clientId]);
    if (!client) return missing(res);
    const {rows}=await req.pickupDb.query('SELECT * FROM ('+page+' AND p.client_id=$1) items WHERE stage<4 AND ($2::bigint IS NULL OR number<$2) ORDER BY number DESC LIMIT 9',[clientId,before]);
    res.json({name:client.name,orders:rows.slice(0,8),before:rows.length>8?rows[7].number:null});
  });
  router.post('/client-history',async (req,res)=>{
    const {clientId,page=0}=req.body;
    if (!valid(clientId,uuid)||!validHistoryPage(page)) return res.sendStatus(400);
    const history=await clientHistory(req.pickupDb,clientId,page);
    if (!history) return missing(res);
    res.json(history);
  });
  router.post('/invite',async (req,res) => {
    if (!req.canInvite) return deny(res);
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
