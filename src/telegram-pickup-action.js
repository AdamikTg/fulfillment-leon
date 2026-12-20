import {createHash} from 'node:crypto';
import {OWNER,STAFF} from '../telegram/command.mjs';
import {transaction} from './database.js';

const positive=/^[1-9]\d{0,14}$/u;
const testScope=/^(-[1-9]\d{0,14}):([1-9]\d{0,9})$/u;
const originId=(group,message)=>{
  const raw=createHash('sha256').update('telegram-test-pickup:'+group+':'+message).digest('hex');
  return raw.slice(0,8)+'-'+raw.slice(8,12)+'-5'+raw.slice(13,16)+'-8'+raw.slice(17,20)+'-'+raw.slice(20,32);
};
const addressValue=text=>typeof text==='string'&&text.trim().length>=2&&text.trim().length<=180&&
  !/[\x00-\x1f\x7f]|https?:|@/iu.test(text)?text.trim():'';

export function mountTelegramPickupAction(router,getDatabase,{scope=()=>process.env.TELEGRAM_ACTION_TEST_SCOPE}={}){
  router.post('/group-pickup-action',async(req,res)=>{
    const allowed=testScope.exec(scope()??'');
    const {chatId,senderId,messageId,clientNumber=null,address=null}=req.body??{};
    if(!allowed||chatId!==allowed[1])return res.json({status:'disabled'});
    if(![OWNER,STAFF].includes(senderId))return res.status(403).json({status:'not_staff'});
    if(typeof messageId!=='string'||!positive.test(messageId))return res.sendStatus(400);
    if(clientNumber!==null&&(typeof clientNumber!=='string'||!/^\d{1,10}$/u.test(clientNumber)||
      clientNumber.replace(/^0+/u,'')!==allowed[2]))return res.json({status:'wrong_client'});
    const place=addressValue(address);
    if(address!==null&&!place)return res.status(422).json({status:'address_required'});
    const db=await getDatabase();
    const result=await transaction(db,async conn=>{
      const {rows:[binding]}=await conn.query(`
        SELECT c.id,c.name FROM telegram_connected_groups g
        JOIN pickup_history_chats h USING(chat_id) JOIN clients c ON c.id=h.client_id
        WHERE g.chat_id=$1 AND g.active AND h.consent='ready'
          AND regexp_replace(trim(c.data::jsonb->>'code'),'^0+','')=$2 AND c.name LIKE 'Учебный клиент%'
        FOR SHARE OF g,h,c`,[chatId,allowed[2]]);
      if(!binding)return {status:'unlinked'};
      if(!place)return {status:'address_required'};
      const id=originId(chatId,messageId), savedAddress='ТЕСТ · '+place+' · не выезжать';
      const params=[id,binding.id,binding.name,savedAddress];
      const {rows:[created]}=await conn.query(`
        INSERT INTO pickups (id,client_id,client_name,number,submitted,address)
        VALUES ($1,$2,$3,nextval('pickup_number'),now(),$4) ON CONFLICT (id) DO NOTHING
        RETURNING number`,params);
      if(created)return {status:'created',number:created.number,clientNumber:allowed[2],address:place};
      const {rows:[existing]}=await conn.query('SELECT number,address FROM pickups WHERE id=$1 AND client_id=$2',[id,binding.id]);
      if(!existing||existing.address!==savedAddress||existing.number==null)return {status:'conflict'};
      return {status:'existing',number:existing.number,clientNumber:allowed[2],address:place};
    });
    res.json(result);
  });
}
