import {createHash} from 'node:crypto';
import {json} from 'express';
import {transaction} from './database.js';
import {readGroupPhoto} from './telegram-group-photo.js';
import {probeWaybillHeader} from './waybill-header-probe.js';
import {groupIdValid,identifyGroup,parseRoutes,recognizeWaybill} from '../telegram/group-waybill.mjs';
import {photoMedia} from '../telegram/context-photo-parser.mjs';
import {OWNER} from '../telegram/command.mjs';
import {normalizePickupItems} from './pickup-items.js';
const msgId=v=>typeof v==='string'&&/^[1-9]\d{0,14}$/u.test(v);
const uuid=v=>typeof v==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(v);
const digest=b=>createHash('sha256').update(b).digest('hex');
const pickupId=(client,hash)=>{const s=digest('telegram-waybill:'+client+':'+hash);return `${s.slice(0,8)}-${s.slice(8,12)}-5${s.slice(13,16)}-8${s.slice(17,20)}-${s.slice(20,32)}`;};
function decode(value){
  if(typeof value!=='string'||value.length>3333336||!/^[A-Za-z0-9+/]+={0,2}$/u.test(value))return null;
  const bytes=Buffer.from(value,'base64');return bytes.toString('base64')===value&&photoMedia(bytes)?bytes:null;
}
const codeSql="coalesce(nullif(trim(c.data::jsonb->>'code'),''),CASE WHEN trim(c.name) ~ '^[0-9]{1,10}$' THEN trim(c.name) END)";
async function uniqueClient(db,number){
  const {rows}=await db.query(`SELECT c.id,c.name FROM clients c WHERE regexp_replace(${codeSql},'^0+','')=$1 ORDER BY c.id LIMIT 2`,[number]);
  return rows.length===1?rows[0]:null;
}
async function binding(db,route){
  if(!route)return null;
  const {rows:[row]}=await db.query(`SELECT c.id,c.name,g.title FROM telegram_connected_groups g
    JOIN pickup_history_chats h USING(chat_id) JOIN clients c ON c.id=h.client_id
    WHERE g.chat_id=$1 AND g.active AND h.consent='ready' AND h.connection_id='group:'||g.chat_id::text FOR SHARE OF g,h,c`,[route.source]);
  if(!row||route.test&&!row.name.startsWith('Учебный клиент'))return null;
  const match=await uniqueClient(db,route.client);
  if(!match||match.id!==row.id)return null;
  return row;
}
async function validDispatch(db,route){
  const {rows:[dest]}=await db.query(`SELECT g.title FROM telegram_connected_groups g WHERE g.chat_id=$1 AND g.active
    AND NOT EXISTS(SELECT 1 FROM pickup_history_chats h WHERE h.chat_id=g.chat_id AND h.client_id IS NOT NULL) FOR SHARE OF g`,[route.dispatch]);
  if(!dest||identifyGroup(dest.title).role!=='dispatch')return null;
  if(route.test&&!/^тест(?=\s|[:·-])/iu.test(dest.title))return null;
  return true;
}
export function mountTelegramWaybill(router,getDatabase,{routes=()=>parseRoutes(process.env.TELEGRAM_WAYBILL_ROUTES),ocr=readGroupPhoto,headerProbe=probeWaybillHeader}={}){
  const config=id=>routes().get(id);
  const body=json({limit:'3500kb'});
  const result=(res,r)=>res.json(r);
  const route=async(id)=>{const r=config(id);if(!r)return null;return await transaction(await getDatabase(),async db=>await binding(db,r)?r:null);};
  router.post('/waybill/route',body,async(req,res)=>{
    const r=await route(req.body?.chatId);return result(res,r?{active:true,client:r.client,dispatch:r.dispatch,test:r.test}:{active:false});
  });
  router.post('/waybill/discovery-state',body,async(req,res)=>{
    const chat=req.body?.chatId;if(!groupIdValid(chat)||process.env.TELEGRAM_WAYBILL_DISCOVERY!=='1')return result(res,{allowed:false});
    const {rows:[g]}=await (await getDatabase()).query('SELECT active FROM telegram_connected_groups WHERE chat_id=$1',[chat]);
    return result(res,g?.active?{allowed:true,owner:OWNER}:{allowed:false});
  });
  router.post('/waybill/suggest',body,async(req,res)=>{
    const {chatId,title,photo}=req.body??{};
    if(!groupIdValid(chatId)||typeof title!=='string'||title.length>255||process.env.TELEGRAM_WAYBILL_DISCOVERY!=='1')return res.sendStatus(403);
    const db=await getDatabase();
    const {rows:[group]}=await db.query('SELECT active,title FROM telegram_connected_groups WHERE chat_id=$1',[chatId]);
    if(!group?.active)return res.sendStatus(403);
    const avatar=photo&&decode(photo)?await ocr(photo):null;
    const info=identifyGroup(title,avatar?.confidence>=85?avatar.text:'');
    if(info.role==='dispatch')return result(res,{suggestion:'Похоже на группу забора. Назначьте её группой для передачи накладных.'});
    if(info.role==='client'){
      const client=await uniqueClient(db,info.number);
      if(client){
        const approved=config(chatId);
        if(approved?.client===info.number&&(!approved.test||client.name.startsWith('Учебный клиент'))){
          const linked=await transaction(db,async conn=>{
            const fresh=await uniqueClient(conn,info.number);if(!fresh||fresh.id!==client.id)return false;
            const {rows:[match]}=await conn.query(`SELECT h.client_id,h.consent FROM pickup_history_chats h JOIN telegram_connected_groups g USING(chat_id)
              WHERE h.chat_id=$1 AND h.connection_id='group:'||h.chat_id::text AND g.active FOR UPDATE OF h`,[chatId]);
            if(!match||match.consent==='no'||match.client_id&&match.client_id!==client.id)return false;
            if(match.consent==='ready')return match.client_id===client.id;
            const {rowCount}=await conn.query("UPDATE pickup_history_chats SET client_id=$2,consent='ready' WHERE chat_id=$1 AND consent IN ('asked','select','verify')",[chatId,client.id]);
            return rowCount===1;
          });
          if(linked)return result(res,{suggestion:'Определён и подключён клиент №'+info.number+'.'});
        }
        return result(res,{suggestion:'Вероятно, клиент №'+info.number+'. Подтвердите привязку один раз в подключённых чатах.'});
      }
    }
    return result(res,{suggestion:'Клиент не определён однозначно. Автоматически данные не привязываю.'});
  });
  router.post('/waybill/intake',body,async(req,res)=>{
    const {chatId,messageId,photo,unique}=req.body??{};
    if(!groupIdValid(chatId)||!msgId(messageId)||unique!=null&&(typeof unique!=='string'||!/^[A-Za-z0-9_-]{1,160}$/u.test(unique)))return res.sendStatus(422);
    const r=await route(chatId);if(!r)return result(res,{status:'disabled'});
    const bytes=decode(photo);if(!bytes)return res.sendStatus(422);
    const hash=digest(bytes);
    const cached=await transaction(await getDatabase(),async db=>{
      const client=await binding(db,r);if(!client)return {status:'disabled'};
      const {rows:[prev]}=await db.query(`SELECT i.pickup_id AS id,p.number,i.review FROM telegram_waybill_intake i JOIN pickups p ON p.id=i.pickup_id
        WHERE i.client_id=$1 AND (i.content_hash=$2 OR ($3::text IS NOT NULL AND i.file_unique_id=$3) OR (i.source_chat=$4 AND i.source_message=$5)) LIMIT 1`,[client.id,hash,unique,chatId,messageId]);
      return prev?{status:'existing',...prev}:null;
    });
    if(cached)return result(res,cached);
    // OCR locally on the site; no customer images sent to model providers.
    const o=await ocr(photo);
    let recognized=recognizeWaybill(o?.text,o?.confidence);
    // In the explicitly scoped test route, preserve a likely printed goods-table
    // photo for manual review, never infer line items from an ambiguous header.
    if(recognized.status==='unknown'&&r.test){
      const candidate=await headerProbe(photo);
      if(candidate?.candidate)recognized={status:'review',rows:[]};
    }
    if(recognized.status==='unknown')return result(res,{status:'not_recognized'});
    const rows=normalizePickupItems(recognized.rows);
    const review=recognized.status==='review'||!rows?.length;
    const type=photoMedia(bytes);
    const out=await transaction(await getDatabase(),async db=>{
      const client=await binding(db,r);if(!client)return {status:'disabled'};
      // Serialize by customer, protecting against same-file resends and concurrent updates.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['waybill:'+client.id]);
      const {rows:[prev]}=await db.query(`SELECT i.pickup_id AS id,p.number,i.review FROM telegram_waybill_intake i JOIN pickups p ON p.id=i.pickup_id
        WHERE i.client_id=$1 AND (i.content_hash=$2 OR ($3::text IS NOT NULL AND i.file_unique_id=$3) OR (i.source_chat=$4 AND i.source_message=$5)) LIMIT 1`,[client.id,hash,unique,chatId,messageId]);
      if(prev)return {status:'existing',...prev};
      const id=pickupId(client.id,hash);
      const {rows:[created]}=await db.query(`INSERT INTO pickups(id,client_id,client_name,number,submitted,file_name,attachment,line_items,line_items_waybill_version,address)
        VALUES($1,$2,$3,nextval('pickup_number'),now(),$4,$5,$6::jsonb,CASE WHEN $7 THEN NULL ELSE 0 END,$8) RETURNING number`,
      [id,client.id,client.name,'Накладная из Telegram.'+(type==='image/png'?'png':'jpg'),bytes,JSON.stringify(review?[]:rows),review,r.test?'ТЕСТ · не выезжать':null]);
      await db.query(`INSERT INTO telegram_waybill_intake(pickup_id,client_id,source_chat,source_message,dispatch_chat,content_hash,file_unique_id,review)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,client.id,chatId,messageId,r.dispatch,hash,unique,review]);
      return {status:'created',id,number:created.number,review};
    });
    return result(res,out);
  });
  router.post('/waybill/claim',body,async(req,res)=>{
    const {chatId,messageId,pickupId:id}=req.body??{};
    if(!groupIdValid(chatId)||!msgId(messageId)||!uuid(id))return res.sendStatus(422);
    const r=config(chatId);if(!r)return result(res,{});
    const out=await transaction(await getDatabase(),async db=>{
      const client=await binding(db,r);if(!client||!await validDispatch(db,r))return {};
      const {rows:[claim]}=await db.query(`UPDATE telegram_waybill_intake SET delivery='sending' WHERE pickup_id=$1 AND client_id=$2 AND source_chat=$3 AND source_message=$4 AND dispatch_chat=$5 AND delivery='pending' RETURNING dispatch_chat::text AS dispatch`,[id,client.id,chatId,messageId,r.dispatch]);
      return claim??{};
    });return result(res,out);
  });
  router.post('/waybill/result',body,async(req,res)=>{
    const {chatId,pickupId:id,outcome}=req.body??{};
    if(!groupIdValid(chatId)||!uuid(id)||!['sent','failed','unknown'].includes(outcome)||!config(chatId))return res.sendStatus(422);
    await (await getDatabase()).query("UPDATE telegram_waybill_intake SET delivery=$3 WHERE pickup_id=$1 AND source_chat=$2 AND delivery='sending'",[id,chatId,outcome]);
    return result(res,{ok:true});
  });
}
