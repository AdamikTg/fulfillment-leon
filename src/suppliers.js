import {clean} from './shared.js';
import {fail,json} from './auth.js';

const limits={name:180,contact:120,phone:60,email:180,notes:1000};
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function supplierEndpoint(db,method,body,role){
  if(method==='GET') return json({suppliers:(await db.prepare('SELECT id,name,contact,phone,email,notes,revision,active FROM warehouse_suppliers ORDER BY active DESC,name,id').all()).results});
  if(method!=='POST')return fail('Метод не поддерживается.',405);
  if(role!=='management')return fail('Изменять поставщиков может руководитель.',403);
  const record=Object.fromEntries(Object.keys(limits).map(key=>[key,clean(body[key])]));
  if(!record.name||Object.entries(limits).some(([key,max])=>record[key].length>max))return fail('Укажите название и проверьте длину полей.',422);
  if(record.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email))return fail('Введите корректную почту.',422);
  let id=body.id;
  if(!id){
    id=crypto.randomUUID();
    await db.prepare('INSERT INTO warehouse_suppliers (id,name,contact,phone,email,notes,revision,active) VALUES (?,?,?,?,?,?,1,1)').bind(id,...Object.values(record)).run();
    return json({id,...record,revision:1,active:1},201);
  }
  if(!idPattern.test(id)||!Number.isSafeInteger(body.revision)||body.revision<1||![0,1].includes(body.active))return fail('Обновите список поставщиков.',422);
  const changed=await db.prepare('UPDATE warehouse_suppliers SET name=?, contact=?, phone=?, email=?, notes=?, active=?, revision=revision+1 WHERE id=? AND revision=?').bind(...Object.values(record),body.active,id,body.revision).run();
  if(changed.meta.changes!==1)return fail('Запись уже изменена. Обновите список.',409);
  return json({id,...record,active:body.active,revision:body.revision+1});
}
