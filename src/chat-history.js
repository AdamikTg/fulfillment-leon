import { Router, json } from 'express';
import { OWNER } from '../telegram/command.mjs';
import { idPattern, plain, uuid, valid } from './pickup.js';
import { transaction } from './database.js';
import { pickupAmount } from '../telegram/pickup-fields.mjs';
import { linkHistory } from './client-history.js';
import { historyChatId, historySource } from '../telegram/history-import.mjs';

const cap=2000;
const gone=res=>res.status(409).json({error:'Откройте подтверждение для этого чата заново.'});
const candidateSelect="SELECT c.id,c.name,c.data::jsonb->>'code' AS code FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id";
const eligibleEntry = entry => ['opening','pickup','receipt','work','shipment','planned'].includes(entry?.kind) &&
  plain(entry.excerpt,240) && (entry.number==null||valid(entry.number,idPattern)) &&
  (entry.link==null||historySource(entry.link)) && Number.isSafeInteger(entry.moment) &&
  entry.moment>0 && entry.moment<4102444800 &&
  (plain(entry.name,120) && plain(entry.unit,16) && pickupAmount(entry.quantity,entry.kind==='opening') ||
    ['work','shipment'].includes(entry.kind) && entry.quantity==null && plain(entry.description,180));

export function historyRouter(getDatabase) {
  const router=Router();
  router.use(json({limit:'450kb'}));
  router.use(async(req,res,next)=>{
    if (req.body?.senderId!==OWNER) return res.sendStatus(403);
    if (!valid(req.body.chat,historyChatId)) return res.sendStatus(400);
    req.db=await getDatabase();
    next();
  });
  router.post('/list',async(req,res)=>{
    const {rows}=await req.db.query("SELECT chat_id,label,consent FROM pickup_history_chats WHERE consent<>'no' ORDER BY chat_id DESC LIMIT 20");
    res.json({chats:rows});
  });
  router.post('/register-group',async(req,res)=>{
    const {chat,label}=req.body;
    if (!chat.startsWith('-') || !plain(label,160)) return res.sendStatus(400);
    const result=await transaction(req.db,async client=>{
      const {rows:[group]}=await client.query('SELECT active FROM telegram_connected_groups WHERE chat_id=$1 FOR SHARE',[chat]);
      if (!group?.active) return null;
      const {rows:[created]}=await client.query(
        "INSERT INTO pickup_history_chats (chat_id,connection_id,label,consent,display_name) VALUES ($1,$2,$3,'asked',$3) ON CONFLICT DO NOTHING RETURNING consent",
        [chat,'group:'+chat,label]);
      // Group enrollment is quiet; the owner opens it explicitly from /admin.
      if (created) return {prompt:false,consent:'asked'};
      const {rows:[record]}=await client.query('SELECT consent FROM pickup_history_chats WHERE chat_id=$1 AND connection_id=$2',[chat,'group:'+chat]);
      return record || null;
    });
    if (!result) return gone(res);
    res.json(result);
  });
  router.post('/observe',async(req,res)=>{
    const {chat,connection,label,displayName}=req.body;
    if (chat.startsWith('-') || !plain(connection,128) || !plain(label,160) || (displayName && !plain(displayName,160))) return res.sendStatus(400);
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
  router.post('/bind-number',async(req,res)=>{
    const {chat,number:requested,clientId=null}=req.body;
    const match=plain(requested,24).match(/^(?:(?:№|#|номер\s+)\s*)?(\d{1,10})$/iu);
    if(!chat.startsWith('-')||!match||!/[1-9]/u.test(match[1])||(clientId!==null&&!valid(clientId,uuid)))
      return res.status(422).json({error:'Введите внутренний номер клиента.'});
    const number=match[1].replace(/^0+/u,'');
    const result=await transaction(req.db,async db=>{
      const {rows:[group]}=await db.query('SELECT active FROM telegram_connected_groups WHERE chat_id=$1 FOR SHARE',[chat]);
      if(!group?.active)return {status:'inactive'};
      const {rows:[record]}=await db.query(`
        SELECT client_id,consent FROM pickup_history_chats
        WHERE chat_id=$1 AND connection_id=$2 FOR UPDATE`,[chat,'group:'+chat]);
      if(!record||record.consent==='no')return {status:'inactive'};
      // Include both explicit numbers and legacy numeric-name cards. Never prefer
      // one silently when both are present; only the owner may pick an exact card.
      const {rows}=await db.query(`SELECT c.id,c.name,c.data::jsonb->>'code' AS code FROM clients c
        WHERE regexp_replace(trim(c.data::jsonb->>'code'),'^0+','')=$1
        OR (coalesce(trim(c.data::jsonb->>'code'),'')='' AND trim(c.name) ~ '^[0-9]{1,10}$' AND regexp_replace(trim(c.name),'^0+','')=$1)
        ORDER BY c.name,c.id LIMIT 21 FOR SHARE`,[number]);
      if(!rows.length)return {status:'not_found'};
      if(rows.length>20)return {status:'ambiguous'};
      const selected=clientId?rows.find(row=>row.id===clientId):rows.length===1?rows[0]:null;
      if(!selected)return clientId?{status:'not_found'}:{status:'ambiguous',number,clients:rows};
      if(record.client_id&&record.client_id!==selected.id)return {status:'already_bound'};
      if(record.consent==='ready'&&record.client_id===selected.id)return {status:'ready',number,name:selected.name};
      if(!['asked','select','verify'].includes(record.consent))return {status:'inactive'};
      await db.query("UPDATE pickup_history_chats SET consent='ready',client_id=$2 WHERE chat_id=$1",[chat,selected.id]);
      return {status:'bound',number,name:selected.name};
    });
    res.json(result);
  });
  router.post('/candidates',async(req,res)=>{
    const {chat,query}=req.body;
    const {rows:[record]}=await req.db.query(
      "SELECT label,display_name FROM pickup_history_chats WHERE chat_id=$1 AND consent='select'",[chat]);
    if (!record) return gone(res);
    const search=plain(query,150);
    // Client numbers are a separate field from INN and must match exactly.
    // Use this only for an explicitly typed group query, not for untrusted group labels.
    const number=chat.startsWith('-')&&search?.match(/^(?:(?:№|#|номер\s+)\s*)?(\d{1,10})$/iu)?.[1];
    if(number&&/[1-9]/.test(number)){
      const {rows}=await req.db.query(candidateSelect+
        " WHERE regexp_replace(trim(c.data::jsonb->>'code'), '^0+', '')=$1 ORDER BY c.name,c.id LIMIT 9",
      [number.replace(/^0+/,'')]);
      return res.json({clients:rows.slice(0,8),more:rows.length>8});
    }
    const {rows}=await req.db.query(candidateSelect+(
      search ? ' WHERE ($1::bigint < 0 OR p.telegram_id IS NULL OR p.telegram_id=$1) AND position(lower($2) in lower(c.name))>0' :
        ' WHERE p.telegram_id=$1 OR (($1::bigint < 0 OR p.telegram_id IS NULL) AND lower(c.name)=lower($2))'
    )+' ORDER BY (p.telegram_id=$1) DESC NULLS LAST,c.name,c.id LIMIT 9',[chat,search || record.display_name || record.label]);
    res.json({clients:rows.slice(0,8),more:rows.length>8});
  });
  router.post('/select',async(req,res)=>{
    const {chat,clientId}=req.body;
    if (!valid(clientId,uuid)) return res.sendStatus(400);
    const {rows:[updated]}=await req.db.query(`
      UPDATE pickup_history_chats h SET consent='verify',client_id=c.id
      FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id
      WHERE h.chat_id=$1 AND h.consent='select' AND c.id=$2 AND ($1::bigint < 0 OR p.telegram_id IS NULL OR p.telegram_id=$1)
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
      const {rows:[selected]}=await client.query(
        "SELECT client_id FROM pickup_history_chats WHERE chat_id=$1 AND connection_id=$2 AND consent='ready' AND client_id IS NOT NULL AND (chat_id>0 OR EXISTS (SELECT 1 FROM telegram_connected_groups g WHERE g.chat_id=pickup_history_chats.chat_id AND g.active)) FOR UPDATE",[chat,connection]);
      if (!selected) return null;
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
      return {added,attached:0,truncated};
    });
    if (!result) return gone(res);
    res.json(result);
  });
  router.post('/orders',async(req,res)=>{
    const {chat,message,position}=req.body;
    if (!valid(message,idPattern)||!Number.isInteger(position)||position<0||position>11) return res.sendStatus(400);
    const {rows}=await req.db.query(`
      SELECT p.number,p.submitted
      FROM pickup_history_chats h JOIN pickups p ON p.client_id=h.client_id
      JOIN pickup_history_evidence e ON e.chat_id=h.chat_id AND e.message_id=$2
      WHERE h.chat_id=$1 AND h.consent='ready' AND p.number IS NOT NULL AND e.entries->$3::integer IS NOT NULL
        AND e.entries->$3::integer->>'kind'<>'opening'
        AND NOT EXISTS (SELECT 1 FROM pickup_history_links WHERE chat_id=$1 AND message_id=$2 AND position=$3)
      ORDER BY p.number DESC LIMIT 8`,[chat,message,position]);
    res.json({orders:rows});
  });
  router.post('/link-record',async(req,res)=>{
    const {chat,message,position,number}=req.body;
    if (![message,number].every(id=>valid(id,idPattern))||!Number.isInteger(position)||position<0||position>11) return res.sendStatus(400);
    if (!await linkHistory(req.db,{chat,message,position,number})) return gone(res);
    res.json({ok:true});
  });
  router.post('/report',async(req,res)=>{
    const {chat,after=null}=req.body;
    if (after!==null && !valid(after,idPattern)) return res.sendStatus(400);
    const {rows:[record]}=await req.db.query(`
      SELECT h.gap,c.name FROM pickup_history_chats h JOIN clients c ON c.id=h.client_id
      WHERE h.chat_id=$1 AND h.consent='ready'`,[chat]);
    if (!record) return gone(res);
    const {rows}=await req.db.query(`SELECT e.message_id,e.entries,
      COALESCE((SELECT jsonb_object_agg(l.position,p.number::text) FROM pickup_history_links l JOIN pickups p ON p.id=l.pickup_id
        WHERE l.chat_id=e.chat_id AND l.message_id=e.message_id),'{}'::jsonb) AS linked
      FROM pickup_history_evidence e WHERE e.chat_id=$1 AND ($2::bigint IS NULL OR e.message_id>$2) ORDER BY e.message_id LIMIT 81`,[chat,after]);
    res.json({evidence:rows.slice(0,80),after:rows.length>80?rows[79].message_id:null,...record});
  });
  return router;
}
