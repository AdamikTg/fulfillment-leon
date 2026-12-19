import { randomBytes,createHash } from 'node:crypto';
import { OWNER } from '../telegram/command.mjs';
const actor=/^[1-9]\d{0,14}$/;
const handle=/^[a-z][a-z0-9_]{4,31}$/;
const name=value=>typeof value==='string'?value.trim().replace(/^@/,'').toLowerCase():'';
const root='telegram_staff:';
const hash=value=>createHash('sha256').update(value).digest('hex');

export async function activeStaff(db,id) {
  if(typeof id!=='string'||!actor.test(id))return false;
  return Boolean((await db.query("SELECT 1 FROM settings WHERE starts_with(key,$1) AND value::jsonb->>'id'=$2 LIMIT 1",[root,id])).rowCount);
}
export async function activeStaffIds(db) {
  const {rows}=await db.query("SELECT DISTINCT value::jsonb->>'id' AS id FROM settings WHERE starts_with(key,$1) AND value::jsonb->>'id' IS NOT NULL",[root]);
  return rows.map(({id})=>id).filter(id=>actor.test(id));
}
export function staffRoutes(router) {
  router.post('/staff-invite',async(req,res)=>{
    if(!req.owner||req.body.senderId!==OWNER)return res.sendStatus(403);
    const username=name(req.body.username);
    if(!handle.test(username))return res.sendStatus(400);
    if(username==='leonpacha01') {
      const {rows:[legacy]}=await req.pickupDb.query('SELECT telegram_id::text AS id FROM pickup_operator WHERE singleton');
      if(actor.test(legacy?.id||'')){
        await req.pickupDb.query(`INSERT INTO settings (key,value) VALUES ($1,$2)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value::jsonb->>'id' IS NULL`,
          [root+username,JSON.stringify({id:legacy.id})]);
        return res.json({active:true});
      }
    }
    const invite=randomBytes(24).toString('base64url');
    const data={invite:hash(invite),expires:Date.now()+86400000};
    const result=await req.pickupDb.query(`INSERT INTO settings (key,value) VALUES ($1,$2)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value::jsonb->>'id' IS NULL
      RETURNING key`,[root+username,JSON.stringify(data)]);
    if(!result.rowCount)return res.json({active:true});
    res.json({invite});
  });
  router.post('/staff-claim',async(req,res)=>{
    const {senderId,invite}=req.body;
    const username=name(req.body.username);
    if(!handle.test(username)||typeof invite!=='string'||!/^[-\w]{32}$/.test(invite))return res.sendStatus(403);
    const result=await req.pickupDb.query(`UPDATE settings SET value=$2
      WHERE key=$1 AND value::jsonb->>'id' IS NULL AND value::jsonb->>'invite'=$3
      AND (value::jsonb->>'expires')::bigint>$4 RETURNING key`,
      [root+username,JSON.stringify({id:senderId}),hash(invite),Date.now()]);
    if(!result.rowCount)return res.sendStatus(403);
    res.json({ok:true});
  });
  router.post('/staff-list',async(req,res)=>{
    if(!req.owner)return res.sendStatus(403);
    const {rows}=await req.pickupDb.query(`SELECT substring(key FROM $2) AS username,
      value::jsonb->>'id' AS id FROM settings WHERE starts_with(key,$1)
      AND (value::jsonb->>'id' IS NOT NULL OR (value::jsonb->>'expires')::bigint>$3) ORDER BY key LIMIT 25`,
      [root,root.length+1,Date.now()]);
    res.json({people:rows});
  });
  router.post('/staff-revoke',async(req,res)=>{
    if(!req.owner)return res.sendStatus(403);
    const username=name(req.body.username);
    if(!handle.test(username))return res.sendStatus(400);
    await req.pickupDb.query('DELETE FROM settings WHERE key=$1',[root+username]);
    res.json({ok:true});
  });
}
