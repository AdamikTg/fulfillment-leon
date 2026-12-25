import { answerAssistant } from './assistant-rag.js';
import { CATALOG_BYTE_LIMIT, CATALOG_LIMIT, sanitizeProduct } from './catalog.js';
import { authenticate, digest, fail, handleAuth, json, roleLoginEnabled, setting } from './auth.js';
import { clean, inspectRows, MAX_ROWS, TYPES, dateText } from './shared.js';
import { assets } from './assets.js';
import { supplierEndpoint } from './suppliers.js';
import { warehouseEndpoint,saveCatalogWithJournal } from './warehouse.js';

const uuid = /^[a-f0-9-]{36}$/;
const issuerFields = {name:120,inn:12,address:210,bank:120,bik:9,correspondent:20,account:20};
const clientFields = {name:120,address:210,code:35};
const indexes = ['invoice','act'];
const exampleOrg = {name:'ИП Примеров Алексей Сергеевич',inn:'000000000001',address:'г. Примерск, ул. Учебная, д. 1',bank:'АО «Учебный банк»',bik:'000000001',correspondent:'00000000000000000002',account:'00000000000000000001',demo:true};
const exampleClient = {name:'ООО «Маяк Маркет»',inn:'0000000001',address:'г. Примерск, ул. Северная, д. 12',code:'001',demo:true};

function dateValid(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0,10)===value;
}
function fields(input,limits) {
  return Object.fromEntries(Object.keys(limits).map(key=>[key,clean(input[key])]));
}
function validateParty(record,limits,org=false) {
  const errors = {};
  for(const [key,max] of Object.entries(limits)) if(record[key].length>max) errors[key]='Максимум '+max+' символов.';
  if(!record.name) errors.name='Введите наименование.';
  if(org && !/^\d{12}$/.test(record.inn)) errors.inn='Введите 12 цифр ИНН.';
  if(org) {
    if(!record.bank) errors.bank='Введите название банка.';
    if(!record.address) errors.address='Введите адрес.';
    if(!/^\d{9}$/.test(record.bik)) errors.bik='Введите 9 цифр БИК.';
    if(!/^\d{20}$/.test(record.account)) errors.account='Введите 20 цифр расчётного счёта.';
    if(record.correspondent && !/^\d{20}$/.test(record.correspondent)) errors.correspondent='Введите 20 цифр корреспондентского счёта.';
  }
  return errors;
}
async function initialize(env) {
  if(env.DEMO_DATA!=='1') return;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO clients (id,name,inn,data) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'demo_seeded') ON CONFLICT(id) DO NOTHING")
      .bind('00000000-0000-4000-8000-000000000001',exampleClient.name,exampleClient.inn,JSON.stringify(exampleClient)),
    env.DB.prepare("INSERT INTO settings SELECT 'org', ? WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'demo_seeded') ON CONFLICT(key) DO NOTHING")
      .bind(JSON.stringify(exampleOrg)),
    env.DB.prepare("INSERT INTO settings VALUES ('demo_seeded', '1') ON CONFLICT(key) DO NOTHING"),
  ]);
}
async function nextNumber(db,type) {
  const top = await db.prepare('SELECT number, number_key FROM documents WHERE type = ? ORDER BY length(number_key) DESC, number_key DESC LIMIT 1')
    .bind(type).first();
  return top ? String(BigInt(top.number_key)+1n).padStart(top.number.length,'0') : '001';
}
function pdfResponse(bytes,fileName,hash,download=false) {
  return new Response(bytes,{headers:{
    'Content-Type':'application/pdf','Cache-Control':'private, no-store',
    'Content-Disposition': (download?'attachment':'inline')+
      "; filename=\"document.pdf\"; filename*=UTF-8''"+encodeURIComponent(fileName),
    ...(hash ? {'X-PDF-Revision':hash}:{}),
  }});
}
const filename = item => (item.type==='act'?'Акт':'Счёт')+' '+item.number+' от '+dateText(item.date)+'.pdf';
const rowBytes = value => value instanceof ArrayBuffer ? value : Uint8Array.from(value);
async function documentInput(body, db, replay=false) {
  const errors={};
  if(!indexes.includes(body.type)) errors.type='Выберите тип документа.';
  const number=clean(body.number);
  if(!/^\d{1,20}$/.test(number)) errors.number='Введите от 1 до 20 цифр.';
  const date=clean(body.date);
  if(!dateValid(date)) errors.date='Укажите дату.';
  const basis=clean(body.basis);
  if(basis.length>240) errors.basis='Максимум 240 символов.';
  const note=body.type==='invoice'?clean(body.waybillNumber):'';
  const noteDate=body.type==='invoice'?clean(body.waybillDate):'';
  const deadline=body.type==='invoice'?clean(body.deadline):'';
  if(note.length>50) errors.waybillNumber='Максимум 50 символов.';
  if(note && !dateValid(noteDate)) errors.waybillDate='Укажите дату накладной.';
  if(noteDate && !note) errors.waybillNumber='Укажите номер накладной.';
  if(deadline && !dateValid(deadline)) errors.deadline='Укажите дату оплаты.';
  if(!Array.isArray(body.rows) || body.rows.length>MAX_ROWS) return {error:fail('В документе может быть до '+MAX_ROWS+' строк.')};
  const {rows,errors:rowErrors,total}=inspectRows(body.rows);
  if(!rows.length && !Object.keys(rowErrors).length) errors.rows='Добавьте хотя бы одну позицию.';
  const validClientId=uuid.test(body.clientId || '');
  const client=validClientId && !replay ? await db.prepare('SELECT data FROM clients WHERE id = ?').bind(body.clientId).first('data') : null;
  if(!validClientId || (!client && !replay)) errors.clientId='Выберите клиента.';
  if(Object.keys(errors).length || Object.keys(rowErrors).length) {
    return {error:fail('Проверьте выделенные поля.',422,{fields:errors,rows:rowErrors})};
  }
  const org=JSON.parse(await setting(db,'org') || 'null');
  if(!org) return {error:fail('Сначала заполните реквизиты ИП.',422)};
  return {data:{type:body.type,number,date,client:client?fields(JSON.parse(client),clientFields):null,org,rows,total,deadline,
    basis:[basis,note && 'Накладная № '+note+' от '+dateText(noteDate)].filter(Boolean).join('. ')}};
}
async function issue(path,body,db) {
  const releasing=path==='/api/issue';
  if(body.testInvoice===true) return fail('Тестовый счёт нельзя сохранять как рабочий документ.',422);
  if(releasing && !uuid.test(body.requestKey || '')) return fail('Обновите форму, чтобы выпустить документ.');
  const earlier=releasing ? await db.prepare('SELECT * FROM documents WHERE request_key = ?').bind(body.requestKey).first() : null;
  const {data,error}=await documentInput(body,db,Boolean(earlier));
  if(error) return error;
  if(earlier) return pdfResponse(rowBytes(earlier.pdf),filename(earlier),await digest(rowBytes(earlier.pdf)),true);
  const {makePDF}=await import('./pdf.js');
  const bytes=await makePDF(data);
  const hash=await digest(bytes);
  if(!releasing) return pdfResponse(bytes,filename(data),hash);
  if(body.previewRevision && body.previewRevision!==hash) {
    return fail('Данные изменились после предпросмотра. Откройте его заново.',409);
  }
  if(bytes.length>1750000) return fail('PDF слишком большой. Разделите позиции на два документа.',422);
  const id=crypto.randomUUID();
  const numberKey=BigInt(data.number).toString();
  const result=await db.prepare(`INSERT INTO documents
    (id, type, number, number_key, date, client, total, pdf, request_key, client_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM clients WHERE id = ?)
    ON CONFLICT DO NOTHING`).bind(id,data.type,data.number,numberKey,data.date,data.client.name,
      String(data.total),bytes.buffer,body.requestKey,body.clientId,body.clientId).run();
  if(result.meta.changes!==1) {
    const prior=await db.prepare('SELECT * FROM documents WHERE request_key = ?').bind(body.requestKey).first();
    if(prior) return pdfResponse(rowBytes(prior.pdf),filename(prior),await digest(rowBytes(prior.pdf)),true);
    return fail('Этот номер уже занят. Укажите другой.',409,{fields:{number:'Этот номер уже занят.'}});
  }
  return pdfResponse(bytes,filename(data),hash,true);
}

async function testInvoice(body) {
  const clientNumber=clean(body.assistantClientNumber);
  const date=clean(body.date);
  if(body.testInvoice!==true||!/^\d{1,10}$/.test(clientNumber)||!dateValid(date)||
      !Array.isArray(body.rows)||!body.rows.length||body.rows.length>MAX_ROWS)
    return fail('Проверьте поля тестового счёта.',422);
  const {rows,errors,total}=inspectRows(body.rows);
  if(!rows.length||total<=0n||Object.keys(errors).length)return fail('Проверьте позиции тестового счёта.',422,{rows:errors});
  const org={name:'Учебный поставщик',inn:'—',address:'',bank:'',bik:'',correspondent:'',account:''};
  const client={name:'Тестовый клиент №'+clientNumber,inn:'—',address:''};
  const {makePDF}=await import('./pdf.js');
  const bytes=await makePDF({type:'invoice',number:'001',date,client,org,rows,total,deadline:'',
    basis:'Тестовый документ. Не для оплаты.',testInvoice:true});
  if(bytes.length>1750000)return fail('Тестовый PDF слишком большой.',422);
  return pdfResponse(bytes,'Тестовый счёт — не для оплаты.pdf',null,false);
}

async function api(request, env, url) {
  const { DB } = env;
  const path = url.pathname;
  const method=request.method;
  if(method!=='GET' && method!=='POST' && method!=='PUT') return fail('Метод недоступен.',405);
  let body={};
  if(method!=='GET') {
    const origin=request.headers.get('Origin');
    if(origin && origin!==url.origin && origin!==env.SITE_ORIGIN) return fail('Запрос отклонён.',403);
    if(!request.headers.get('Content-Type')?.startsWith('application/json')) return fail('Ожидается JSON.',415);
    const bodyLimit=path==='/api/assistant/ask' ? 49152 :
      path==='/api/catalog' ? CATALOG_BYTE_LIMIT+1024 :
      path==='/api/issue' || path==='/api/preview' || path==='/api/assistant/test-invoice' ? 524288 : 200000;
    if(Number(request.headers.get('Content-Length'))>bodyLimit) return fail('Слишком много данных.',413);
    try {
      const raw=await request.text();
      if(new TextEncoder().encode(raw).length>bodyLimit) return fail('Слишком много данных.',413);
      body=JSON.parse(raw);
      if(!body || typeof body!=='object' || Array.isArray(body)) return fail('Ожидается объект JSON.');
    } catch { return fail('Не удалось прочитать данные.'); }
  }
  if(method==='POST') {
    const auth=await handleAuth(path,request,env,body);
    if(auth) return auth;
  }
  const session=await authenticate(request,env);
  if(path==='/api/session' && method==='GET') return json({signedIn:!!session,first:session?.first || false,role:session?.role || null,roleLogin:roleLoginEnabled(env)});
  if(!session) return fail('Войдите, чтобы продолжить.',401);
  if(session.first) return fail('Смените временный пароль, чтобы продолжить.',403);
  if(path==='/api/warehouse') return warehouseEndpoint(DB,method,body,session.role);
  if(path==='/api/warehouse/suppliers') return supplierEndpoint(DB,method,body,session.role);
  if(path==='/api/assistant/ask' && method==='POST') return answerAssistant(request,env,body);
  if(path==='/api/assistant/test-invoice' && method==='POST') return testInvoice(body);
  if(path==='/api/catalog' && method==='GET') {
    return json(JSON.parse(await setting(DB,'catalog') || 'null') || {version:null,products:[]});
  }
  if(path==='/api/catalog' && method==='PUT') {
    if(!Array.isArray(body.products) || body.products.length>CATALOG_LIMIT || (!body.products.length && body.version===null)) {
      return fail('Проверьте количество товаров. Максимум — '+CATALOG_LIMIT+'.',422);
    }
    const products=body.products.map(sanitizeProduct);
    if(products.some(item=>!item)) return fail('Проверьте данные товаров.',422);
    if(body.version!==null && (typeof body.version!=='string' || !uuid.test(body.version))) return fail('Обновите каталог и повторите загрузку.',409);
    if(body.version && body.confirmReplace!==true) return fail('Подтвердите замену каталога.',409);
    const catalog={version:crypto.randomUUID(),products};
    const value=JSON.stringify(catalog);
    if(new TextEncoder().encode(value).length>CATALOG_BYTE_LIMIT) return fail('Каталог слишком большой. Сократите объём дополнительных данных.',413);
    const current=await setting(DB,'catalog');
    const currentVersion=JSON.parse(current || 'null')?.version ?? null;
    const stale=()=>fail('Каталог уже обновили. Закройте окно, обновите страницу и повторите загрузку.',409);
    if(currentVersion!==body.version) return stale();
    const result=await saveCatalogWithJournal(DB,current,catalog,session.role);
    if(result.error)return fail(result.error,result.status);
    if(!result.saved) return stale();
    return json(catalog);
  }
  if(path==='/api/workspace' && method==='GET') {
    await initialize(env);
    const listing=await DB.prepare('SELECT id,data FROM clients ORDER BY rowid DESC').all();
    const [invoice,act]=await Promise.all(indexes.map(type=>nextNumber(DB,type)));
    return json({
      clients:listing.results.map(item=>({...fields(JSON.parse(item.data),clientFields),id:item.id,...(JSON.parse(item.data).demo?{demo:true}:{})})).sort((a,b)=>a.name.localeCompare(b.name,'ru')),
      org:JSON.parse(await setting(DB,'org') || 'null'),
      numbers:{invoice,act},
    });
  }
  if(path==='/api/org' && method==='PUT') {
    const record=fields(body,issuerFields);
    const errors=validateParty(record,issuerFields,true);
    if(Object.keys(errors).length) return fail('Проверьте поля.',422,{fields:errors});
    await DB.prepare("INSERT INTO settings VALUES ('org', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(JSON.stringify(record)).run();
    return json(record);
  }
  if(path==='/api/clients' && method==='POST') {
    const record=fields(body,clientFields);
    const errors=validateParty(record,clientFields);
    if(Object.keys(errors).length) return fail('Проверьте поля.',422,{fields:errors});
    const existingId=clean(body.id);
    const id=existingId || crypto.randomUUID();
    if(!uuid.test(id)) return fail('Неверный идентификатор клиента.');
    const previous=existingId ? await DB.prepare('SELECT data FROM clients WHERE id=?').bind(id).first('data') : null;
    if(existingId&&!previous) return fail('Клиент уже удалён.',404);
    // Keep retired fields on existing rows, but never read them for new documents or client forms.
    const stored=previous?{...JSON.parse(previous),...record}:record;
    const statement=existingId
      ? DB.prepare('UPDATE clients SET name=?, data=? WHERE id=?').bind(record.name,JSON.stringify(stored),id)
      : DB.prepare('INSERT INTO clients (id,name,inn,data) VALUES (?, ?, ?, ?)').bind(id,record.name,'',JSON.stringify(record));
    if((await statement.run()).meta.changes!==1) return fail('Клиент уже удалён.',404);
    return json({...record,id});
  }
  if(path==='/api/clients/remove' && method==='POST') {
    const id=clean(body.id);
    if(!uuid.test(id)) return fail('Неверный идентификатор клиента.');
    await DB.prepare('DELETE FROM clients WHERE id = ?').bind(id).run();
    return json({id});
  }
  if(path==='/api/history' && method==='GET') {
    const query=clean(url.searchParams.get('q')).toLocaleLowerCase('ru').slice(0,120);
    const rows=await DB.prepare('SELECT id,type,number,date,client,total FROM documents ORDER BY created DESC, rowid DESC').all();
    return json(rows.results.filter(item=>!query || (item.number+' '+item.client).toLocaleLowerCase('ru').includes(query)));
  }
  if(path.startsWith('/api/pdf/') && method==='GET') {
    const id=path.slice('/api/pdf/'.length);
    if(!uuid.test(id)) return fail('Документ не найден.',404);
    const item=await DB.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first();
    return item ? pdfResponse(rowBytes(item.pdf),filename(item),null,true) : fail('Документ не найден.',404);
  }
  if((path==='/api/issue' || path==='/api/preview') && method==='POST') return issue(path,body,DB);
  return fail('Страница не найдена.',404);
}

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    try {
      if(url.pathname.startsWith('/api/')) return await api(request,env,url);
      const asset=assets[url.pathname==='/'?'/index.html':url.pathname];
      if(!asset || !['GET','HEAD'].includes(request.method)) return new Response('Страница не найдена.',{status:404});
      return new Response(request.method==='HEAD'?null:asset.data,{headers:{
        'Content-Type':asset.type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Cache-Control':/^\/(?:chunk|spreadsheet)-[A-Z0-9]+\.js$/.test(url.pathname)
          ?'public, max-age=31536000, immutable'
          :asset.type.startsWith('font')?'public, max-age=86400':'no-cache',
        'Content-Security-Policy':url.pathname==='/ocr/worker.js'
          ?"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'"
          :"default-src 'self'; style-src 'self'; script-src 'self'; frame-src blob:; object-src 'none'; base-uri 'none'; form-action 'self'",
      }});
    } catch(error) {
      console.error('Reestr:',error.message);
      return fail('Не удалось выполнить операцию. Попробуйте ещё раз.',500);
    }
  },
};
