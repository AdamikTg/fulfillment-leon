import { Router, json } from 'express';
import { OWNER } from '../telegram/command.mjs';
import { idPattern, plain, uuid, valid } from './pickup.js';
import { transaction } from './database.js';
import { pickupAmount } from '../telegram/pickup-fields.mjs';

const cap=2000;
const gone=res=>res.status(409).json({error:'Откройте подтверждение для этого чата заново.'});
const candidateSelect='SELECT c.id,c.name,c.inn FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id';
const eligibleEntry = entry => ['opening','pickup','receipt','shipment'].includes(entry?.kind) &&
  plain(entry.name,120) && plain(entry.unit,16) && plain(entry.excerpt,240) &&
  pickupAmount(entry.quantity,entry.kind==='opening') && Number.isSafeInteger(entry.moment) &&
  entry.moment>0 && entry.moment<4102444800;

export function historyRouter(getDatabase) {
  const router=Router();
  router.use(json({limit:'450kb'}));
  router.use(async(req,res,next)=>{
    if (req.body?.senderId!==OWNER) return res.sendStatus(403);
    if (!valid(req.body.chat,idPattern)) return res.sendStatus(400);
    req.db=await getDatabase();
    next();
  });
  router.post('/list',async(req,res)=>{
    const {rows}=await req.db.query("SELECT chat_id,label,consent FROM pickup_history_chats WHERE consent<>'no' ORDER BY chat_id DESC LIMIT 20");
    res.json({chats:rows});
  });
  router.post('/observe',async(req,res)=>{
    const {chat,connection,label,displayName}=req.body;
    if (!plain(connection,128) || !plain(label,160) || (displayName && !plain(displayName,160))) return res.sendStatus(400);
    const {rows:[created]}=await req.db.query(
      "INSERT INTO pickup_history_chats (chat_id,connection_id,label,consent,display_name) VALUES ($1,$2,$3,'asked',$4) ON CONFLICT DO NOTHING RETURNING consent",
      [chat,connection,label,displayName||null]);
    if (created) return res.json({prompt:true,consent:'asked'});
    const {rows:[saved]}=await req.db.query(
      'UPDATE pickup_history_chats SET connection_id=$2 WHERE chat_id=$1 RETURNING consent',[chat,connection]);
    res.json({consent:saved?.consent});
  });
  router.post('/answer',async(req,res)=>{
    const {chat,step,accept}=req.body;
    if (!['asked','verify'].includes(step) || typeof accept!=='boolean') return res.sendStatus(400);
    const status=accept ? step==='asked'?'select':'ready' : 'no';
    const {rows:[updated]}=await req.db.query(
      "UPDATE pickup_history_chats SET consent=$2,client_id=CASE WHEN $2='no' THEN NULL ELSE client_id END WHERE chat_id=$1 AND consent=$3 RETURNING *",
      [chat,status,step]);
    if (!updated) return gone(res);
    res.json({chat:updated});
  });
  router.post('/candidates',async(req,res)=>{
    const {chat,query}=req.body;
    const {rows:[record]}=await req.db.query(
      "SELECT label,display_name FROM pickup_history_chats WHERE chat_id=$1 AND consent='select'",[chat]);
    if (!record) return gone(res);
    const search=plain(query,150);
    const {rows}=await req.db.query(candidateSelect+(
      search ? ' WHERE (p.telegram_id IS NULL OR p.telegram_id=$1) AND (position(lower($2) in lower(c.name))>0 OR c.inn=$2)' :
        ' WHERE p.telegram_id=$1 OR (p.telegram_id IS NULL AND lower(c.name)=lower($2))'
    )+' ORDER BY (p.telegram_id=$1) DESC NULLS LAST,c.name,c.id LIMIT 9',[chat,search || record.display_name || record.label]);
    res.json({clients:rows.slice(0,8),more:rows.length>8});
  });
  router.post('/select',async(req,res)=>{
    const {chat,clientId}=req.body;
    if (!valid(clientId,uuid)) return res.sendStatus(400);
    const {rows:[updated]}=await req.db.query(`
      UPDATE pickup_history_chats h SET consent='verify',client_id=c.id
      FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id
      WHERE h.chat_id=$1 AND h.consent='select' AND c.id=$2 AND (p.telegram_id IS NULL OR p.telegram_id=$1)
      RETURNING c.name`,[chat,clientId]);
    if (!updated) return gone(res);
    res.json(updated);
  });
  router.post('/status',async(req,res)=>{
    const {rows:[record]}=await req.db.query(
      'SELECT chat_id,connection_id,label,consent,client_id FROM pickup_history_chats WHERE chat_id=$1',[req.body.chat]);
    if (!record) return gone(res);
    res.json(record);
  });
  router.post('/draft',async(req,res)=>{
    const {chat,connection,messages,gap=false}=req.body;
    if (!plain(connection,128) || typeof gap!=='boolean' || !Array.isArray(messages) || messages.length>20 ||
        !messages.every(message=>valid(message?.id,idPattern) && Array.isArray(message.entries) &&
          message.entries.length>=1 && message.entries.length<=12 && message.entries.every(eligibleEntry))) return res.sendStatus(422);
    const result=await transaction(req.db,async client=>{
      const {rowCount}=await client.query(
        "SELECT chat_id FROM pickup_history_chats WHERE chat_id=$1 AND connection_id=$2 AND consent='ready' AND client_id IS NOT NULL FOR UPDATE",[chat,connection]);
      if (!rowCount) return null;
      const {rows:[total]}=await client.query(
        'SELECT count(*)::int AS count FROM pickup_history_evidence WHERE chat_id=$1',[chat]);
      let added=0,truncated=false;
      for (const message of messages) {
        if (total.count+added>=cap) {truncated=true;break;}
        const response=await client.query(
          'INSERT INTO pickup_history_evidence (chat_id,message_id,entries) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
          [chat,message.id,JSON.stringify(message.entries)]);
        added+=response.rowCount;
      }
      if (gap || truncated) await client.query('UPDATE pickup_history_chats SET gap=true WHERE chat_id=$1',[chat]);
      return {added,truncated};
    });
    if (!result) return gone(res);
    res.json(result);
  });
  router.post('/report',async(req,res)=>{
    const {chat,after=null}=req.body;
    if (after!==null && !valid(after,idPattern)) return res.sendStatus(400);
    const {rows:[record]}=await req.db.query(`
      SELECT h.gap,c.name FROM pickup_history_chats h JOIN clients c ON c.id=h.client_id
      WHERE h.chat_id=$1 AND h.consent='ready'`,[chat]);
    if (!record) return gone(res);
    const {rows}=await req.db.query('SELECT message_id,entries FROM pickup_history_evidence WHERE chat_id=$1 AND ($2::bigint IS NULL OR message_id>$2) ORDER BY message_id LIMIT 81',[chat,after]);
    res.json({evidence:rows.slice(0,80),after:rows.length>80?rows[79].message_id:null,...record});
  });
  return router;
}
