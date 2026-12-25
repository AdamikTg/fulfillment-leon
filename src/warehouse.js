import {clean} from './shared.js';
import {fail,json,setting} from './auth.js';
import {CATALOG_BYTE_LIMIT,normalizeProductName} from './catalog.js';
const CLIENT='Номер клиента', STOCK='Остаток, шт.';
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const max=999999999999;
const int=v=>typeof v==='string'&&/^(0|[1-9]\d{0,11})$/.test(v)?Number(v):null;
const get=(p,key)=>p?.extra?.find(pair=>pair[0]===key)?.[1]??'';
const code=v=>/^\d{1,10}$/.test(v)&&/[1-9]/.test(v)?v.replace(/^0+(?=\d)/,''):'';
const productKey=p=>JSON.stringify([code(get(p,CLIENT)),p.sku.trim().toLocaleLowerCase('ru')||normalizeProductName(p.name).toLocaleLowerCase('ru'),p.unit.trim().toLocaleLowerCase('ru')]);
const record=(p,index)=>({index,name:p.name,sku:p.sku,unit:p.unit,client:get(p,CLIENT),stock:int(get(p,STOCK)),ambiguous:false});
function records(products){const counts=new Map();for(const p of products)counts.set(productKey(p),(counts.get(productKey(p))??0)+1);return products.map((p,index)=>({...record(p,index),ambiguous:counts.get(productKey(p))>1||!code(get(p,CLIENT))}));}
const newCatalog=products=>({version:crypto.randomUUID(),products});
const tooLarge=catalog=>new TextEncoder().encode(JSON.stringify(catalog)).length>CATALOG_BYTE_LIMIT;
const normalizeMovement=m=>({...m,before:m.before===null?null:Number(m.before),after:m.after===null?null:Number(m.after),delta:m.delta===null?null:Number(m.delta)});
const findMovement=async(db,id)=>{const x=await db.prepare('SELECT * FROM warehouse_movements WHERE id=?').bind(id).first();return x?normalizeMovement(x):null;};
const stale=()=>fail('Каталог обновился. Обновите страницу и повторите операцию.',409);
function movement(p,before,after,kind,reason,role,extra={}){return {id:crypto.randomUUID(),client_code:get(p,CLIENT),name:p.name,sku:p.sku,unit:p.unit,kind,before,after,delta:before===null||after===null?null:after-before,reason,actor_role:role,created:new Date().toISOString(),signature:'',supplier_id:null,...extra};}
// All writes to the shared catalog and its movement journal use the same transaction.
// A failed compare-and-swap cannot append a movement; retries cannot apply twice.
async function save(db,current,catalog,movements,requestId=null){
  const value=JSON.stringify(catalog);
  const write=current===null?db.prepare("INSERT INTO settings (key,value) VALUES ('catalog',?) ON CONFLICT(key) DO NOTHING").bind(value):
    db.prepare("UPDATE settings SET value=? WHERE key='catalog' AND value=?"+(requestId?' AND NOT EXISTS (SELECT 1 FROM warehouse_movements WHERE id=?)':'')).bind(...(requestId?[value,current,requestId]:[value,current]));
  const inserts=[];
  for(let offset=0;offset<movements.length;offset+=100){
    const chunk=movements.slice(offset,offset+100);
    const select=chunk.map(()=>"SELECT CAST(? AS TEXT) AS id,CAST(? AS TEXT) AS client_code,CAST(? AS TEXT) AS name,CAST(? AS TEXT) AS sku,CAST(? AS TEXT) AS unit,CAST(? AS TEXT) AS kind,CAST(? AS BIGINT) AS before,CAST(? AS BIGINT) AS after,CAST(? AS BIGINT) AS delta,CAST(? AS TEXT) AS reason,CAST(? AS TEXT) AS actor_role,CAST(? AS TEXT) AS created,CAST(? AS TEXT) AS signature,CAST(? AS TEXT) AS supplier_id").join(' UNION ALL ');
    const args=chunk.flatMap(m=>[m.id,m.client_code,m.name,m.sku,m.unit,m.kind,m.before,m.after,m.delta,m.reason,m.actor_role,m.created,m.signature,m.supplier_id]);
    inserts.push(db.prepare('INSERT INTO warehouse_movements(id,client_code,name,sku,unit,kind,before,after,delta,reason,actor_role,created,signature,supplier_id) SELECT * FROM ('+select+') entries WHERE EXISTS (SELECT 1 FROM settings WHERE key=\'catalog\' AND value=?)').bind(...args,value));
  }
  const [changed,...logged]=await db.batch([write,...inserts]);
  if(changed.meta.changes!==1)return false;
  if(logged.reduce((n,r)=>n+r.meta.changes,0)!==movements.length)throw Error('Movement transaction invariant failed');
  return true;
}
// Existing Excel imports and manual changes stay available, but are recorded as
// catalog edits, not falsely described as physical receipts or shipments.
export async function saveCatalogWithJournal(db,current,catalog,role){
  const old=JSON.parse(current||'null')?.products??[];
  const group=products=>{const m=new Map();for(const p of products){if(!code(get(p,CLIENT)))continue;const k=productKey(p);m.set(k,[...(m.get(k)??[]),p]);}return m;};
  const from=group(old),to=group(catalog.products),changes=[];
  for(const key of new Set([...from.keys(),...to.keys()])){
    const a=from.get(key)??[],b=to.get(key)??[];
    if(a.length>1||b.length>1){
      // Do not guess individual balances when a catalog contains duplicate identities.
      const stockList=arr=>JSON.stringify(arr.map(p=>int(get(p,STOCK))).filter(v=>v!==null).sort((a,b)=>a-b));
      if(stockList(a)!==stockList(b))return {error:'Нельзя изменить остатки неоднозначных позиций. Уточните артикулы в каталоге.',status:422};
      continue;
    }
    const before=int(get(a[0],STOCK)),after=int(get(b[0],STOCK));
    if(before!==after)changes.push(movement(b[0]??a[0],before,after,'catalog','Обновление каталога',role));
  }
  return {saved:await save(db,current,catalog,changes)};
}
export async function warehouseEndpoint(db,method,body,role){
  if(method==='GET'){
    const [current,history]=await Promise.all([setting(db,'catalog'),db.prepare('SELECT id,client_code,name,sku,unit,kind,before,after,delta,reason,actor_role,created,supplier_id FROM warehouse_movements ORDER BY created DESC,id DESC LIMIT 500').all()]);
    const catalog=JSON.parse(current||'null')??{version:null,products:[]};
    return json({version:catalog.version,products:records(catalog.products),movements:history.results.map(normalizeMovement)});
  }
  if(method!=='POST')return fail('Метод недоступен.',405);
  if(!['staff','management'].includes(role))return fail('Недостаточно прав.',403);
  if(!idPattern.test(body.id??'')||!idPattern.test(body.version??'')||!Number.isSafeInteger(body.index)||body.index<0||!['receipt','shipment','inventory'].includes(body.kind))return fail('Проверьте операцию.',422);
  if(body.kind==='inventory'&&role!=='management')return fail('Инвентаризацию подтверждает руководитель.',403);
  const quantity=int(body.quantity),reason=typeof body.reason==='string'?clean(body.reason):'';
  if(quantity===null||(body.kind!=='inventory'&&quantity===0)||!reason||reason.length>300)return fail('Укажите количество и причину операции.',422);
  const supplierId=body.supplierId||null;
  if(supplierId&&(body.kind!=='receipt'||!idPattern.test(supplierId)))return fail('Поставщик указывается только для приёмки.',422);
  const signature=JSON.stringify([body.version,body.index,body.kind,quantity,reason,supplierId]);
  let previous=await findMovement(db,body.id);
  const retry=()=>previous.signature===signature?json({movement:previous,replayed:true}):fail('Этот ключ операции уже использован.',409);
  if(previous)return retry();
  if(supplierId&&!(await db.prepare('SELECT id FROM warehouse_suppliers WHERE id=? AND active=1').bind(supplierId).first()))return fail('Поставщик не найден или в архиве.',422);
  const current=await setting(db,'catalog'),catalog=JSON.parse(current||'null');
  if(!catalog||catalog.version!==body.version)return stale();
  const target=records(catalog.products)[body.index],product=catalog.products[body.index];
  if(!target||target.ambiguous)return fail('Уточните клиентский номер или артикул в каталоге.',422);
  const before=target.stock;
  if(before===null&&body.kind!=='inventory')return fail('Остаток неизвестен. Сначала проведите инвентаризацию.',422);
  const after=body.kind==='inventory'?quantity:before+(body.kind==='receipt'?quantity:-quantity);
  if(after<0||after>max)return fail('Недостаточный остаток или превышен лимит количества.',422);
  if(before===after)return fail('Остаток не изменился.',422);
  const products=catalog.products.map((p,index)=>index===body.index?{...p,extra:[...p.extra.filter(pair=>pair[0]!==STOCK),[STOCK,String(after)]]}:p);
  const next=newCatalog(products);
  if(tooLarge(next))return fail('Каталог слишком большой.',413);
  const entry=movement(product,before,after,body.kind,reason,role,{id:body.id,signature,supplier_id:supplierId});
  if(!await save(db,current,next,[entry],body.id)){
    previous=await findMovement(db,body.id);
    return previous?retry():stale();
  }
  return json({movement:entry,version:next.version},201);
}
