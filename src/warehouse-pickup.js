import {randomUUID} from 'node:crypto';
import {transaction} from './database.js';
import {normalizeProductName,CATALOG_BYTE_LIMIT} from './catalog.js';
const key=v=>String(v??'').trim().replace(/^0+(?=\d)/,'');
const name=v=>normalizeProductName(v).toLocaleLowerCase('ru').replace(/\s+/gu,' ').trim();
const unit=v=>String(v??'').trim().toLocaleLowerCase('ru').replace(/\.$/,'');
const extra=(p,k)=>p.extra?.find(pair=>pair[0]===k)?.[1]??'';
const amount=v=>typeof v==='string'&&/^(0|[1-9]\d{0,11})(?:\.0{1,6})?$/.test(v)?Number(v):null;
const limit=999999999999;
const refuse=(status,error)=>({status,error});
// Posting a waybill is separate from recognizing a photo or confirming a pickup.
// A pickup can be posted once, only after physical receipt and explicit per-line quantities.
export async function postPickupReceipt(pool,id,revision,waybillVersion,role){
  if(!['staff','management'].includes(role))return refuse(403,'Недостаточно прав.');
  if(!Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(waybillVersion)||waybillVersion<0)return refuse(422,'Откройте заявку заново.');
  return transaction(pool,async db=>{
    const {rows:[pickup]}=await db.query('SELECT id,number,client_id,line_items,line_items_revision,waybill_version,line_items_waybill_version,file_name FROM pickups WHERE id=$1 AND number IS NOT NULL FOR UPDATE',[id]);
    if(!pickup)return refuse(404,'Заявка не найдена.');
    const {rows:[already]}=await db.query('SELECT created,positions FROM warehouse_pickup_receipts WHERE pickup_id=$1',[id]);
    if(already)return {status:200,posted:true,replayed:true,...already};
    if(pickup.line_items_revision!==revision||pickup.waybill_version!==waybillVersion)return refuse(409,'Накладная изменилась. Откройте заявку заново.');
    if(pickup.file_name&&pickup.line_items_waybill_version!==pickup.waybill_version)return refuse(422,'Проверьте позиции текущей накладной.');
    const {rows:[stage]}=await db.query('SELECT max(stage) AS stage FROM pickup_stages WHERE pickup_id=$1',[id]);
    if(Number(stage.stage)!==2&&Number(stage.stage)!==3)return refuse(409,'Сначала подтвердите фактическую приёмку на склад. Отгруженный забор не проводится повторно.');
    const {rows:[client]}=await db.query('SELECT data FROM clients WHERE id=$1',[pickup.client_id]);
    const code=key(JSON.parse(client?.data??'{}').code);
    if(!/^\d{1,10}$/.test(code)||!/[1-9]/.test(code))return refuse(422,'Укажите внутренний номер клиента.');
    // Refuse ambiguous client numbers, even if a product happens to match.
    const {rows:codes}=await db.query("SELECT id,data FROM clients WHERE ltrim(data::jsonb->>'code','0')=$1",[code]);
    if(codes.length!==1)return refuse(422,'У нескольких клиентов совпадает внутренний номер.');
    const rows=pickup.line_items;
    if(!Array.isArray(rows)||!rows.length||rows.some(r=>amount(r.received)===null))return refuse(422,'Укажите фактически принятые штуки для каждой позиции (включая 0).');
    const {rows:[stored]}=await db.query("SELECT value FROM settings WHERE key='catalog' FOR UPDATE");
    const catalog=JSON.parse(stored?.value??'null');
    if(!catalog)return refuse(422,'Каталог товаров пока пуст.');
    const changes=new Map();
    for(const row of rows){const qty=amount(row.received);if(qty===0)continue;
      const matches=catalog.products.map((p,index)=>({p,index})).filter(({p})=>key(extra(p,'Номер клиента'))===code&&name(p.name)===name(row.name)&&unit(p.unit)===unit(row.unit));
      if(matches.length!==1)return refuse(422,'Для товара «'+row.name+'» требуется однозначная карточка этого клиента с той же единицей измерения.');
      const {p,index}=matches[0],stock=amount(extra(p,'Остаток, шт.'));
      if(stock===null)return refuse(422,'Для товара «'+row.name+'» не указан остаток до этой поставки. Уточните его в каталоге или проведите фактическую инвентаризацию вместо повторного поступления.');
      const change=changes.get(index)??{p,before:stock,after:stock};change.after+=qty;
      if(change.after>limit)return refuse(422,'Превышен допустимый остаток товара.');changes.set(index,change);
    }
    if(!changes.size)return refuse(422,'Нет принятых товаров для оприходования.');
    const next={version:randomUUID(),products:catalog.products.map((p,index)=>changes.has(index)?{...p,extra:[...p.extra.filter(pair=>pair[0]!=='Остаток, шт.'),['Остаток, шт.',String(changes.get(index).after)]]}:p)};
    const value=JSON.stringify(next);if(new TextEncoder().encode(value).length>CATALOG_BYTE_LIMIT)return refuse(413,'Каталог слишком большой.');
    const created=new Date().toISOString();
    await db.query("UPDATE settings SET value=$1 WHERE key='catalog'",[value]);
    for(const change of changes.values())await db.query(`INSERT INTO warehouse_movements(id,client_code,name,sku,unit,kind,before,after,delta,reason,actor_role,created,signature,supplier_id)
      VALUES ($1,$2,$3,$4,$5,'receipt',$6,$7,$8,$9,$10,$11,$12,NULL)`,[randomUUID(),extra(change.p,'Номер клиента'),change.p.name,change.p.sku,change.p.unit,change.before,change.after,change.after-change.before,'Приёмка по заявке №'+pickup.number,role,created,'pickup:'+id]);
    await db.query('INSERT INTO warehouse_pickup_receipts(pickup_id,number,created,positions,line_items_revision,waybill_version) VALUES ($1,$2,$3,$4,$5,$6)',[id,String(pickup.number),created,changes.size,revision,waybillVersion]);
    return {status:201,posted:true,created,positions:changes.size};
  });
}
