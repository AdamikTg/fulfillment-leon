import { historyChatId } from '../telegram/history-import.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router, json } from 'express';
import { authenticate, sessionKey } from './auth.js';
import { databaseBinding, transaction } from './database.js';
import { clientHistory,validHistoryPage,pendingHistory,linkHistory } from './client-history.js';
import { addPickupCatalogItems } from './pickup-catalog.js';
import { normalizePickupItems } from './pickup-items.js';
import { postPickupReceipt } from './warehouse-pickup.js';
import { OWNER } from '../telegram/command.mjs';
import { pickupAmount, pickupFileBytes, pickupNextStage } from '../telegram/pickup-fields.mjs';

export const idPattern = /^[1-9]\d{0,14}$/;
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{24,64}$/;
export const token = () => randomBytes(24).toString('base64url');
export const hash = value => createHash('sha256').update(value).digest('hex');
export const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
const approved = id => id === OWNER || (process.env.PICKUP_INVITER_TELEGRAM_IDS || '').split(',').some(value => value.trim() === id);
const fail = (res, status, error) => res.status(status).json({ error });
const fields = 'id,number,submitted,address,phone,file_name,last_message,collected,quantity,unit,delivery';
const listing = 'id,number,submitted,address,collected,quantity,unit';
export const latestStage = "COALESCE((SELECT max(CASE WHEN stage=3 THEN 2 ELSE stage END) FROM pickup_stages WHERE pickup_id=p.id),CASE WHEN p.collected IS NULL THEN 0 ELSE 1 END) AS stage";
export const stageHistory = `COALESCE((SELECT jsonb_agg(jsonb_build_object('stage',stage,'confirmed',confirmed,'data',data,'delivery',delivery)
  ORDER BY stage) FROM pickup_stages WHERE pickup_id=p.id AND stage<>3),'[]'::jsonb) AS stages`;

const validPhone = value => /^\+?[\d ()-]+$/.test(value) && /^\d{7,15}$/.test(value.replace(/\D/g, ''));
export const plain = (value, max) => typeof value === 'string' && value.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';

const badWaybill='Проверьте накладную. Максимальный размер файла — 2,5 МБ.';
function decodeWaybill(file) {
  const name=plain(file?.name,150).replace(/[\\/]/g,'_');
  if(!name||typeof file?.data!=='string'||file.data.length>Math.ceil(pickupFileBytes/3)*4||
     !/^[A-Za-z0-9+/]+={0,2}$/.test(file.data))return null;
  const bytes=Buffer.from(file.data,'base64');
  if(!bytes.length||bytes.length>pickupFileBytes||bytes.toString('base64')!==file.data)return null;
  return {name,bytes};
}

export function mountPickupSite(app, getDatabase) {
  const router = Router();
  app.use('/api/pickups', router);
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = (process.env.VERCEL ? 'https://' : 'http://') + req.get('host');
    if (req.method !== 'GET' && req.get('origin') && req.get('origin') !== origin) {
      return fail(res, 403, 'Запрос отклонён.');
    }
    const request = new Request(origin, { headers: { cookie: req.get('cookie') || '' } });
    req.pickupKey = await sessionKey(request);
    if (!req.pickupKey) return fail(res, 401, 'Войдите, чтобы продолжить.');
    req.pickupDb = await getDatabase();
    const session = await authenticate(request, { ...process.env, DB: databaseBinding(req.pickupDb) });
    if (!session || session.first) return fail(res, 403, 'Войдите, чтобы продолжить.');
    req.canManagePickup = session.role === 'management';
    next();
  });
  router.post('/', (req, res, next) => {
    if (!req.canManagePickup) return fail(res, 403, 'Создавать заявки может только руководство.');
    next();
  }, json({ limit: '3900kb' }), async (req, res) => {
    const { id, clientId, file, rows:rawRows } = req.body ?? {};
    if (!valid(id, uuid) || !valid(clientId, uuid)) return fail(res, 422, 'Выберите клиента.');
    const lineItems=normalizePickupItems(rawRows===undefined?[]:rawRows);
    if(!lineItems||lineItems.some(row=>row.received!==null))
      return fail(res,422,'Проверьте наименование, единицу измерения, количество и цену. Фактическое количество вносится после создания заявки.');
    const address = plain(req.body.address, 350);
    const phone = plain(req.body.phone, 45);
    const destination = plain(req.body.plannedDestination, 350);
    if (req.body.plannedDestination != null &&
        (typeof req.body.plannedDestination !== 'string' || (req.body.plannedDestination.trim() && !destination))) return fail(res, 422, 'Укажите место назначения длиной до 350 символов в одну строку.');
    if (req.body.address != null && !address) return fail(res, 422, 'Проверьте место забора.');
    if (req.body.phone != null && !validPhone(phone)) return fail(res, 422, 'Проверьте контактный номер.');
    const decoded=file==null?null:decodeWaybill(file);
    if(file!=null&&!decoded)return fail(res,422,badWaybill);
    const fileName=decoded?.name??null, attachment=decoded?.bytes??null;
    const params = [id, clientId, address || null, phone || null, fileName, attachment, destination || null, JSON.stringify(lineItems)];
    const { rows: [created] } = await req.pickupDb.query(`
      INSERT INTO pickups (id,client_id,client_name,telegram_id,number,submitted,address,phone,file_name,attachment,planned_destination,line_items,line_items_waybill_version)
      SELECT $1,c.id,c.name,p.telegram_id,nextval('pickup_number'),now(),$3,$4,$5,$6,$7,$8::jsonb,
        CASE WHEN jsonb_array_length($8::jsonb)>0 THEN 0 END
      FROM clients c LEFT JOIN pickup_links p ON p.client_id=c.id WHERE c.id=$2
      ON CONFLICT (id) DO NOTHING RETURNING id,number`, params);
    if (created) return res.status(201).json(created);
    const { rows: [previous] } = await req.pickupDb.query(`
      SELECT id,number FROM pickups WHERE id=$1 AND client_id=$2 AND address IS NOT DISTINCT FROM $3 AND phone IS NOT DISTINCT FROM $4
      AND file_name IS NOT DISTINCT FROM $5 AND attachment IS NOT DISTINCT FROM $6
      AND planned_destination IS NOT DISTINCT FROM $7 AND line_items=$8::jsonb
      AND last_message=0 AND number IS NOT NULL`, params);
    if (!previous) return fail(res, 409, 'Не удалось создать заявку. Проверьте карточку клиента и откройте форму заново.');
    res.json(previous);
  });
  router.post('/:id/file',json({limit:'3900kb'}),async(req,res)=>{
    const id=req.params.id;
    if(!valid(id,uuid))return fail(res,404,'Заявка не найдена.');
    const file=decodeWaybill(req.body?.file);
    if(!file)return fail(res,422,badWaybill);
    const {rows:[saved]}=await req.pickupDb.query(
      'UPDATE pickups SET file_name=$2,attachment=$3,waybill_version=waybill_version+1 WHERE id=$1 AND number IS NOT NULL AND attachment IS NULL RETURNING file_name,waybill_version',
      [id,file.name,file.bytes]);
    if(saved)return res.status(201).json(saved);
    const {rows:[existing]}=await req.pickupDb.query('SELECT file_name FROM pickups WHERE id=$1 AND number IS NOT NULL',[id]);
    if(!existing)return fail(res,404,'Заявка не найдена.');
    return fail(res,409,'В заявке уже есть накладная. Обновите карточку.');
  });
  router.post('/:id/file/replace', (req,res,next)=>{
    if(!req.canManagePickup)return fail(res,403,'Заменять накладные может только руководство.');
    next();
  }, json({limit:'3900kb'}),async(req,res)=>{
    const id=req.params.id;
    if(!valid(id,uuid))return fail(res,404,'Заявка не найдена.');
    const file=decodeWaybill(req.body?.file);
    if(!file)return fail(res,422,badWaybill);
    const outcome=await transaction(req.pickupDb,async client=>{
      const {rows:[current]}=await client.query(
        'SELECT file_name,attachment FROM pickups WHERE id=$1 AND number IS NOT NULL FOR UPDATE',[id]);
      if(!current)return 404;
      if(!current.attachment||!current.file_name)return 409;
      if(current.file_name===file.name&&Buffer.from(current.attachment).equals(file.bytes))return 200;
      await client.query('INSERT INTO pickup_waybill_revisions(pickup_id,file_name,attachment) VALUES ($1,$2,$3)',
        [id,current.file_name,current.attachment]);
      await client.query('UPDATE pickups SET file_name=$2,attachment=$3,waybill_version=waybill_version+1 WHERE id=$1',[id,file.name,file.bytes]);
      return 200;
    });
    if(outcome===404)return fail(res,404,'Заявка не найдена.');
    if(outcome===409)return fail(res,409,'В заявке пока нет накладной. Обновите карточку.');
    res.json({file_name:file.name});
  });
  router.put('/:id/items', json({limit:'72kb'}), async(req,res)=>{
    const id=req.params.id, revision=req.body?.revision, waybillVersion=req.body?.waybillVersion;
    const addCatalog=req.body?.addCatalog===true;
    if(addCatalog&&!req.canManagePickup)return fail(res,403,'Добавлять товары из накладной может только руководство.');
    const rows=normalizePickupItems(req.body?.rows);
    if(!valid(id,uuid))return fail(res,404,'Заявка не найдена.');
    if(!Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(waybillVersion)||waybillVersion<0||!rows)return fail(res,422,'Проверьте наименование, единицу измерения, количества и цену в каждой строке.');
    const result=await transaction(req.pickupDb,async client=>{
      const {rows:[current]}=await client.query(
        'SELECT client_id,line_items,line_items_revision,waybill_version FROM pickups WHERE id=$1 AND number IS NOT NULL FOR UPDATE',[id]);
      if(!current)return 404;
      if(current.line_items_revision!==revision||current.waybill_version!==waybillVersion)return 409;
      if(!req.canManagePickup){
        const withoutActual=items=>items.map(({name,unit,ordered,price})=>[name,unit,ordered,price]);
        if(JSON.stringify(withoutActual(rows))!==JSON.stringify(withoutActual(current.line_items)))return 403;
      }
      let catalogAdded=0;
      if(addCatalog&&rows.length){
        const {rows:[customer]}=await client.query('SELECT data FROM clients WHERE id=$1',[current.client_id]);
        const code=JSON.parse(customer?.data??'{}').code;
        await client.query("INSERT INTO settings (key,value) VALUES ('catalog',$1) ON CONFLICT(key) DO NOTHING",
          [JSON.stringify({version:null,products:[]})]);
        const {rows:[catalog]}=await client.query("SELECT value FROM settings WHERE key='catalog' FOR UPDATE");
        const result=addPickupCatalogItems(JSON.parse(catalog.value).products,rows,code);
        if(result.error){
          const error=new Error(result.error);error.catalogValidation=true;throw error;
        }
        catalogAdded=result.added.length;
        if(catalogAdded)await client.query("UPDATE settings SET value=$1 WHERE key='catalog'",
          [JSON.stringify({ version:randomUUID(),products:result.products })]);
      }
      const {rows:[saved]}=await client.query(
        'UPDATE pickups SET line_items=$2::jsonb,line_items_revision=line_items_revision+1,'+
        'line_items_waybill_version=CASE WHEN $3::boolean THEN waybill_version ELSE line_items_waybill_version END '+
        'WHERE id=$1 RETURNING line_items,line_items_revision,waybill_version,line_items_waybill_version',
        [id,JSON.stringify(rows),req.canManagePickup]);
      return {...saved,catalogAdded};
    }).catch(error=>{
      if(error.catalogValidation)return {validationError:error.message};
      throw error;
    });
    if(result===404)return fail(res,404,'Заявка не найдена.');
    if(result===409)return fail(res,409,'Позиции или накладная изменились. Откройте заявку заново.');
    if(result===403)return fail(res,403,'Сотрудник может менять только принятое количество.');
    if(result.validationError)return fail(res,422,result.validationError);
    res.json(result);
  });
  router.use(json({ limit: '4kb' }));

  router.get('/', async (req, res) => {
    const { rows } = await req.pickupDb.query(
      'SELECT ' + listing + ',client_name,delivery,' + latestStage + `,EXISTS(SELECT 1 FROM pickup_stages WHERE pickup_id=p.id AND stage<>3 AND delivery='failed') AS failed_stage FROM pickups p WHERE number IS NOT NULL ORDER BY number DESC`);
    res.json(rows);
  });
  router.get('/access', async (req, res) => {
    const { rows: [grant] } = await req.pickupDb.query(
      'SELECT telegram_id FROM pickup_staff_sessions WHERE session_key=$1 AND expires>now()', [req.pickupKey]);
    res.json({ allowed: !!grant && approved(grant.telegram_id) });
  });
  router.post('/access', async (req, res) => {
    if (!valid(req.body?.code, tokenPattern)) return fail(res, 400, 'Введите код из Telegram.');
    const accepted = await transaction(req.pickupDb, async client => {
      const { rows: [grant] } = await client.query(
        'DELETE FROM pickup_access_codes WHERE code_hash=$1 AND expires>now() RETURNING telegram_id', [hash(req.body.code)]);
      if (!grant || !approved(grant.telegram_id)) return false;
      await client.query("INSERT INTO pickup_staff_sessions VALUES ($1,$2,now()+interval '8 hours') ON CONFLICT (session_key) DO UPDATE SET telegram_id=excluded.telegram_id,expires=excluded.expires", [req.pickupKey, grant.telegram_id]);
      return true;
    });
    if (!accepted) return fail(res, 403, 'Код истёк или уже использован.');
    res.json({ allowed: true });
  });
  router.post('/invite', async (req, res) => {
    const { clientId } = req.body ?? {};
    if (!valid(clientId, uuid)) return fail(res, 400, 'Клиент не выбран.');
    const name = process.env.PICKUP_BOT_USERNAME;
    if (!valid(name, /^[A-Za-z0-9_]{5,32}$/)) return fail(res, 503, 'Имя Telegram-бота ещё не настроено.');
    const secret = token();
    const result = await transaction(req.pickupDb, async client => {
      const { rows: [grant] } = await client.query(
        'SELECT telegram_id FROM pickup_staff_sessions WHERE session_key=$1 AND expires>now()', [req.pickupKey]);
      if (!grant || !approved(grant.telegram_id)) return 403;
      const { rowCount } = await client.query('SELECT id FROM clients WHERE id=$1 FOR UPDATE', [clientId]);
      if (!rowCount) return 404;
      const linked = await client.query('SELECT 1 FROM pickup_links WHERE client_id=$1', [clientId]);
      if (linked.rowCount) return 409;
      await client.query('DELETE FROM pickup_invites WHERE client_id=$1', [clientId]);
      await client.query("INSERT INTO pickup_invites VALUES ($1,$2,now()+interval '24 hours')", [hash(secret), clientId]);
      return 201;
    });
    if (result !== 201) return fail(res, result, {
      403: 'Подтвердите право выдачи приглашений через Telegram.',
      404: 'Клиент уже удалён.',
      409: 'Telegram клиента уже привязан.',
    }[result]);
    res.status(201).json({ url: 'https://t.me/' + name + '?start=p_' + secret });
  });
  router.get('/review',async (req,res)=>{
    if (!req.canManagePickup) return fail(res,403,'Проверка записей доступна руководству.');
    const page=Number(req.query.page ?? 0);
    if (!validHistoryPage(page)) return fail(res,400,'Неверная страница.');
    res.json(await pendingHistory(req.pickupDb,page));
  });
  router.get('/review/:id/orders',async (req,res)=>{
    if (!req.canManagePickup) return fail(res,403,'Проверка записей доступна руководству.');
    if (!valid(req.params.id,uuid)) return fail(res,400,'Неверный клиент.');
    const {rows}=await req.pickupDb.query(
      'SELECT number,submitted,'+latestStage+' FROM pickups p WHERE client_id=$1 AND number IS NOT NULL ORDER BY number DESC',[req.params.id]);
    res.json(rows);
  });
  router.post('/review',async (req,res)=>{
    if (!req.canManagePickup) return fail(res,403,'Проверка записей доступна руководству.');
    const {chat,message,position,number}=req.body ?? {};
    if (!valid(chat,historyChatId)||![message,number].every(id=>valid(id,idPattern))||!Number.isInteger(position)||position<0||position>11) {
      return fail(res,400,'Выберите заявку.');
    }
    if (!await linkHistory(req.pickupDb,{chat,message,position,number})) {
      return fail(res,409,'Запись уже проверена или заявка не относится к этому клиенту.');
    }
    res.json({ok:true});
  });
  router.get('/clients/:id/card',async(req,res)=>{
    const id=req.params.id, page=Number(req.query.page??0);
    if(!valid(id,uuid)||!Number.isSafeInteger(page)||page<0||page>10000)return fail(res,400,'Неверный запрос.');
    const {rows:[client]}=await req.pickupDb.query('SELECT id,name FROM clients WHERE id=$1',[id]);
    if(!client)return fail(res,404,'Клиент не найден.');
    const limit=25;
    const [documents,pickups,lastWaybill]=await Promise.all([
      req.pickupDb.query(`
        SELECT d.id,d.type,d.number,d.date,d.total,(d.client_id IS NULL) AS legacy
        FROM documents d WHERE d.client_id=$1 OR (
          d.client_id IS NULL AND d.client=$2 AND
          NOT EXISTS (SELECT 1 FROM clients c WHERE c.name=$2 AND c.id<>$1)
        )
        ORDER BY d.created DESC,d.rowid DESC LIMIT $3 OFFSET $4`,[id,client.name,limit+1,page*limit]),
      req.pickupDb.query(`
        SELECT p.id,p.number,p.submitted,p.address,p.phone,p.planned_destination,p.file_name,p.collected,p.quantity,p.unit,p.collected_comment,p.line_items,p.line_items_revision,p.waybill_version,p.line_items_waybill_version,
          ${latestStage}, ${stageHistory}
        FROM pickups p WHERE p.client_id=$1 AND p.number IS NOT NULL
        ORDER BY (COALESCE((SELECT max(stage) FROM pickup_stages WHERE pickup_id=p.id),0)<4) DESC,p.number DESC
        LIMIT 1`,[id]),
      req.pickupDb.query(`
        SELECT id,number,file_name,submitted,line_items,line_items_revision,waybill_version,line_items_waybill_version FROM pickups
        WHERE client_id=$1 AND number IS NOT NULL AND attachment IS NOT NULL
        ORDER BY number DESC LIMIT 1`,[id]),
    ]);
    const pickup=pickups.rows[0]??null;
    const waybill=pickup?.file_name?{id:pickup.id,number:pickup.number,file_name:pickup.file_name,line_items:pickup.line_items,line_items_revision:pickup.line_items_revision,waybill_version:pickup.waybill_version,line_items_waybill_version:pickup.line_items_waybill_version}:lastWaybill.rows[0]??null;
    res.json({documents:documents.rows.slice(0,limit),next:documents.rows.length>limit?page+1:null,pickup,waybill});
  });
  router.get('/clients/:id/history',async (req,res)=>{
    const page=Number(req.query.page ?? 0);
    if (!valid(req.params.id,uuid) || !validHistoryPage(page)) return fail(res,400,'Неверный запрос.');
    const history=await clientHistory(req.pickupDb,req.params.id,page);
    if (!history) return fail(res,404,'Клиент не найден.');
    res.json(history);
  });
  router.get('/:id/file', async (req, res) => {
    if (!valid(req.params.id, uuid)) return fail(res, 404, 'Накладная не найдена.');
    const { rows: [item] } = await req.pickupDb.query(
      'SELECT file_name,attachment FROM pickups WHERE id=$1 AND number IS NOT NULL', [req.params.id]);
    if (!item?.attachment) return fail(res, 404, 'Накладная не найдена.');
    res.attachment(item.file_name).set('Content-Type', 'application/octet-stream')
      .set('X-Content-Type-Options', 'nosniff').send(item.attachment);
  });
  router.get('/:id', async (req, res) => {
    if (!valid(req.params.id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const { rows: [item] } = await req.pickupDb.query(
      'SELECT ' + fields + ',client_name,client_id,planned_destination,price,line_items,line_items_revision,waybill_version,line_items_waybill_version,' + latestStage + ',' + stageHistory + ' FROM pickups p WHERE id=$1 AND number IS NOT NULL', [req.params.id]);
    if (!item) return fail(res, 404, 'Заявка не найдена.');
    const {rows:[receipt]}=await req.pickupDb.query('SELECT created,positions FROM warehouse_pickup_receipts WHERE pickup_id=$1',[req.params.id]);
    res.json({ ...item, canSetPrice: req.canManagePickup,warehouseReceipt:receipt??null });
  });
  router.post('/:id/warehouse-receive',async(req,res)=>{
    if(!valid(req.params.id,uuid))return fail(res,404,'Заявка не найдена.');
    if(req.body?.confirmed!==true)return fail(res,422,'Подтвердите, что эта приёмка ещё не внесена в складской учёт.');
    const result=await postPickupReceipt(req.pickupDb,req.params.id,req.body.revision,req.body.waybillVersion,req.canManagePickup?'management':'staff');
    if(result.error)return fail(res,result.status,result.error);
    res.status(result.status).json(result);
  });
  router.post('/:id/details', async(req,res)=>{
    if(!req.canManagePickup)return fail(res,403,'Изменять заявку может только руководство.');
    const id=req.params.id;
    if(!valid(id,uuid))return fail(res,404,'Заявка не найдена.');
    const {address:rawAddress,phone:rawPhone,plannedDestination:value}=req.body??{};
    const changePickup=rawAddress!==undefined||rawPhone!==undefined;
    const address=plain(rawAddress,350),phone=plain(rawPhone,45),destination=plain(value,350);
    if(changePickup&&(!address||!validPhone(phone)))return fail(res,422,'Проверьте место забора и контактный номер.');
    if(typeof value!=='string'||(value.trim()&&!destination))return fail(res,422,'Место назначения должно быть в одну строку, до 350 символов.');
    const outcome=await transaction(req.pickupDb,async client=>{
      const {rows:[pickup]}=await client.query('SELECT collected FROM pickups WHERE id=$1 AND number IS NOT NULL FOR UPDATE',[id]);
      if(!pickup)return 404;
      const {rows:[shipped]}=await client.query('SELECT 1 FROM pickup_stages WHERE pickup_id=$1 AND stage=4',[id]);
      if(shipped||(changePickup&&pickup.collected))return 409;
      await client.query('UPDATE pickups SET address=COALESCE($2,address),phone=COALESCE($3,phone),planned_destination=$4 WHERE id=$1',
        [id,changePickup?address:null,changePickup?phone:null,destination||null]);
      return 200;
    });
    if(outcome===404)return fail(res,404,'Заявка не найдена.');
    if(outcome===409)return fail(res,409,'Этап заявки уже изменился. Откройте карточку заново.');
    res.json({ok:true});
  });
  router.post('/:id/destination', async (req, res) => {
    if (!req.canManagePickup) return fail(res, 403, 'Менять место назначения может только руководство.');
    const id=req.params.id, value=req.body?.plannedDestination;
    if (!valid(id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const destination=plain(value,350);
    if (typeof value !== 'string' || (value.trim() && !destination)) {
      return fail(res, 422, 'Укажите место назначения длиной до 350 символов в одну строку.');
    }
    const result=await transaction(req.pickupDb,async client=>{
      const {rows:[pickup]}=await client.query('SELECT id FROM pickups WHERE id=$1 AND number IS NOT NULL FOR UPDATE',[id]);
      if (!pickup) return 404;
      const {rows:[shipped]}=await client.query('SELECT 1 FROM pickup_stages WHERE pickup_id=$1 AND stage=4',[id]);
      if (shipped) return 409;
      await client.query('UPDATE pickups SET planned_destination=$2 WHERE id=$1',[id,destination||null]);
      return 200;
    });
    if (result===404) return fail(res,404,'Заявка не найдена.');
    if (result===409) return fail(res,409,'Заявка уже отгружена. Место назначения не изменилось.');
    res.json({planned_destination:destination||null});
  });
  router.post('/:id/price', async (req, res) => {
    if (!req.canManagePickup) return fail(res, 403, 'Выставлять цену может только руководство.');
    if (!valid(req.params.id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const price = typeof req.body?.price === 'string' ? req.body.price.trim().replace(',', '.') : '';
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(price)) return fail(res, 422, 'Введите цену в рублях с точностью до двух знаков.');
    const { rows: [item] } = await req.pickupDb.query(
      'UPDATE pickups SET price=$1 WHERE id=$2 AND number IS NOT NULL RETURNING price', [price,req.params.id]);
    if (!item) return fail(res, 404, 'Заявка не найдена.');
    res.json(item);
  });
  router.post('/:id/remove', async (req, res) => {
    if (!req.canManagePickup) return fail(res, 403, 'Удалять заявки может только руководство.');
    if (!valid(req.params.id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const {rowCount}=await req.pickupDb.query('DELETE FROM pickups WHERE id=$1 AND number IS NOT NULL',[req.params.id]);
    if (!rowCount) return fail(res, 404, 'Заявка уже удалена или не найдена.');
    res.json({ok:true});
  });
  router.post('/:id/collect', collectPickup);
  router.post('/:id/stage', advancePickup);
  router.use((_req, res) => fail(res, 404, 'Адрес не найден.'));
}

export async function collectPickup(req, res) {
    if (!valid(req.params.id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const quantity = pickupAmount(req.body?.quantity);
    const unit = plain(req.body?.unit, 28);
    if (!quantity || !unit) return fail(res, 422, 'Введите фактическое количество больше нуля и единицу измерения.');
    const comment=plain(req.body?.comment,350);
    if (req.body?.comment && !comment) return fail(res,422,'Сократите комментарий до 350 символов в одну строку.');
    const result = await req.pickupDb.query(
      "UPDATE pickups SET collected=now(),quantity=$1,unit=$2,collected_comment=$4,delivery=CASE WHEN telegram_id IS NOT NULL THEN 'pending' END WHERE id=$3 AND number IS NOT NULL AND collected IS NULL RETURNING " + fields,
      [quantity, unit, req.params.id,comment||null]);
    if (!result.rowCount) return fail(res, 409, 'Заявка уже подтверждена или не найдена.');
    res.json(result.rows[0]);
}

export async function advancePickup(req, res) {
    if (!valid(req.params.id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const { stage, quantity, reason, destination, tracking, loadedQuantity, comment } = req.body ?? {};
    let data;
    if (stage === 2) {
      data = { quantity: pickupAmount(quantity,true), reason: plain(reason,350) };
      if (data.quantity == null) return fail(res, 422, 'Введите фактическое количество на складе.');
      if (reason && !data.reason) return fail(res, 422, 'Укажите причину длиной до 350 символов в одну строку.');
    } else if (stage === 4) {
      data = { destination: plain(destination,350), tracking: plain(tracking,120) };
      if (!data.destination || (tracking && !data.tracking)) return fail(res, 422, 'Проверьте место отгрузки и трек-номер.');
      if (loadedQuantity!==undefined && loadedQuantity!=='') {
        data.loadedQuantity=pickupAmount(loadedQuantity);
        if (!data.loadedQuantity) return fail(res,422,'Введите количество загруженного товара больше нуля.');
      }
    } else return fail(res, 422, 'Неверный этап.');

    const note=plain(comment,350);
    if (comment && !note) return fail(res,422,'Сократите комментарий до 350 символов в одну строку.');
    if (note) data.comment=note;
    const saved = await transaction(req.pickupDb, async client => {
      const { rows: [pickup] } = await client.query(
        'SELECT collected,telegram_id FROM pickups WHERE id=$1 AND number IS NOT NULL FOR UPDATE', [req.params.id]);
      if (!pickup) return 404;
      const { rows: [previous] } = await client.query(
        'SELECT max(stage) AS stage FROM pickup_stages WHERE pickup_id=$1', [req.params.id]);
      if (!pickup.collected || stage !== pickupNextStage(previous.stage ?? 1)) return 409;
      await client.query('INSERT INTO pickup_stages (pickup_id,stage,data,delivery) VALUES ($1,$2,$3,$4)',
        [req.params.id,stage,data,pickup.telegram_id ? 'pending' : null]);
      return 200;
    });
    if (saved === 404) return fail(res, 404, 'Заявка не найдена.');
    if (saved === 409) return fail(res, 409, 'Этап уже изменился. Откройте заявку заново.');
    res.json({ ok: true });
}

export function pickupBotRouter(getDatabase) {
  const router = Router();
  router.use(json({ limit: '3900kb' }));

  router.post('/code', async (req, res) => {
    const { telegramId } = req.body ?? {};
    if (!valid(telegramId, idPattern) || !approved(telegramId)) return fail(res, 403, 'Нет доступа.');
    const code = token();
    await (await getDatabase()).query(
      "INSERT INTO pickup_access_codes VALUES ($1,$2,now()+interval '5 minutes')", [hash(code), telegramId]);
    res.json({ code });
  });
  router.post('/link', async (req, res) => {
    const { telegramId, invite } = req.body ?? {};
    if (!valid(telegramId, idPattern) || !valid(invite, tokenPattern)) return fail(res, 400, 'Неверное приглашение.');
    const linked = await transaction(await getDatabase(), async client => {
      const { rows: [found] } = await client.query(
        'DELETE FROM pickup_invites WHERE token_hash=$1 AND expires>now() RETURNING client_id', [hash(invite)]);
      if (!found) return false;
      const { rowCount } = await client.query('INSERT INTO pickup_links VALUES ($1,$2) ON CONFLICT DO NOTHING', [telegramId, found.client_id]);
      return rowCount === 1;
    });
    res.json({ linked });
  });
  router.post('/notices/next', async (_req, res) => {
    const pool = await getDatabase();
    await pool.query("UPDATE pickups SET delivery='failed' WHERE delivery='sending' AND delivery_at<now()-interval '2 minutes'");
    const { rows } = await pool.query(
      "UPDATE pickups SET delivery='sending',delivery_at=now() WHERE id IN (SELECT id FROM pickups WHERE delivery='pending' ORDER BY number LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id,number,telegram_id,quantity,unit");
    res.json(rows[0] ?? null);
  });
  router.post('/notices', async (req, res) => {
    const { id, delivered } = req.body ?? {};
    if (!valid(id, uuid) || typeof delivered !== 'boolean') return fail(res, 400, 'Неверный результат уведомления.');
    await (await getDatabase()).query("UPDATE pickups SET delivery=$1 WHERE id=$2 AND delivery='sending'", [delivered ? 'sent' : 'failed', id]);
    res.json({ ok: true });
  });

  router.post('/stage-notices/next', async (_req, res) => {
    const pool = await getDatabase();
    await pool.query("UPDATE pickup_stages SET delivery='failed' WHERE delivery='sending' AND delivery_at<now()-interval '2 minutes'");
    const { rows: [notice] } = await pool.query(`
      WITH candidate AS (
        SELECT s.pickup_id,s.stage,p.number,p.telegram_id,p.quantity,p.unit
        FROM pickup_stages s JOIN pickups p ON p.id=s.pickup_id
        WHERE s.stage<>3 AND s.delivery='pending' AND p.delivery NOT IN ('pending','sending') AND NOT EXISTS (
          SELECT 1 FROM pickup_stages earlier WHERE earlier.pickup_id=s.pickup_id
            AND earlier.stage<>3 AND earlier.stage<s.stage AND earlier.delivery IN ('pending','sending'))
        ORDER BY s.confirmed,s.pickup_id,s.stage LIMIT 1 FOR UPDATE OF s SKIP LOCKED
      )
      UPDATE pickup_stages s SET delivery='sending',delivery_at=now() FROM candidate c
      WHERE s.pickup_id=c.pickup_id AND s.stage=c.stage
      RETURNING s.pickup_id AS id,s.stage,s.data,c.number,c.telegram_id,c.quantity,c.unit`);
    res.json(notice ?? null);
  });
  router.post('/stage-notices', async (req, res) => {
    const { id, stage, delivered } = req.body ?? {};
    if (!valid(id, uuid) || ![2,3,4].includes(stage) || typeof delivered !== 'boolean') {
      return fail(res, 400, 'Неверный результат уведомления.');
    }
    await (await getDatabase()).query(
      "UPDATE pickup_stages SET delivery=$1 WHERE pickup_id=$2 AND stage=$3 AND delivery='sending'",
      [delivered ? 'sent' : 'failed',id,stage]);
    res.json({ ok:true });
  });

  router.use(async (req, res, next) => {
    if (!valid(req.body?.telegramId, idPattern)) return fail(res, 400, 'Неверный Telegram ID.');
    req.pickupDb = await getDatabase();
    const { rows: [link] } = await req.pickupDb.query(
      'SELECT c.id,c.name FROM pickup_links p JOIN clients c ON c.id=p.client_id WHERE p.telegram_id=$1', [req.body.telegramId]);
    if (!link) return fail(res, 403, 'Приглашение обязательно.');
    req.pickupClient = link;
    next();
  });
  router.post('/state', async (req, res) => {
    const { rows: [draft] } = await req.pickupDb.query(
      'SELECT ' + fields + ' FROM pickups WHERE telegram_id=$1 AND client_id=$2 AND number IS NULL', [req.body.telegramId, req.pickupClient.id]);
    res.json({ draft: draft ?? null });
  });
  router.post('/mine', async (req, res) => {
    const { telegramId, before = null } = req.body;
    if (before !== null && !valid(before, idPattern)) return fail(res, 400, 'Неверная страница.');
    const { rows } = await req.pickupDb.query(
      'SELECT ' + listing + ',' + latestStage + ' FROM pickups p WHERE telegram_id=$1 AND client_id=$2 AND number IS NOT NULL AND ($3::bigint IS NULL OR number<$3) ORDER BY number DESC LIMIT 11',
      [telegramId, req.pickupClient.id, before]);
    const orders = rows.slice(0, 10);
    res.json({ orders, before: rows.length > 10 ? orders.at(-1).number : null });
  });
  router.post('/detail', async (req, res) => {
    const { telegramId, id } = req.body;
    if (!valid(id, uuid)) return fail(res, 404, 'Заявка не найдена.');
    const { rows: [order] } = await req.pickupDb.query(
      'SELECT ' + listing + ',' + latestStage + ',' + stageHistory + ' FROM pickups p WHERE telegram_id=$1 AND client_id=$2 AND id=$3 AND number IS NOT NULL',
      [telegramId,req.pickupClient.id,id]);
    if (!order) return fail(res, 404, 'Заявка не найдена.');
    for (const step of order.stages) {
      delete step.data.comment;
      delete step.data.reason;
    }
    res.json({ order });
  });
  router.post('/start', async (req, res) => {
    const { id, name } = req.pickupClient;
    const person = req.body.telegramId;
    await transaction(req.pickupDb, async client => {
      await client.query('DELETE FROM pickups WHERE telegram_id=$1 AND client_id<>$2 AND number IS NULL', [person,id]);
      await client.query('INSERT INTO pickups (id,client_id,client_name,telegram_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [randomUUID(),id,name,person]);
    });
    const { rows: [draft] } = await req.pickupDb.query(
      'SELECT ' + fields + ' FROM pickups WHERE telegram_id=$1 AND client_id=$2 AND number IS NULL', [person,id]);
    res.json({ draft: draft ?? null });
  });

  router.post('/step', async (req, res) => {
    const { id, telegramId, messageId, stage } = req.body;
    if (!valid(id, uuid) || !valid(messageId, idPattern)) return fail(res, 400, 'Неверный шаг.');
    let values;
    let assignment;
    let condition;
    if (stage === 'address' || stage === 'phone') {
      const value = plain(req.body.value, stage === 'address' ? 350 : 45);
      if (!value || (stage === 'phone' && !validPhone(value))) {
        return fail(res, 422, 'Проверьте введённое значение.');
      }
      values = [value];
      assignment = stage === 'address' ? 'address=$5' : 'phone=$5';
      condition = stage === 'address' ? 'address IS NULL' : 'address IS NOT NULL AND phone IS NULL';
    } else if (stage === 'file') {
      const name = plain(req.body.name, 150);
      const encoded = req.body.data;
      if (!name || typeof encoded !== 'string' || encoded.length > Math.ceil(pickupFileBytes / 3) * 4 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return fail(res, 422, 'Неверный файл.');
      const buffer = Buffer.from(encoded, 'base64');
      if (!buffer.length || buffer.length > pickupFileBytes) return fail(res, 422, 'Файл превышает лимит.');
      values = [name.replace(/[\\/]/g, '_'), buffer];
      assignment = 'file_name=$5,attachment=$6';
      condition = 'phone IS NOT NULL AND attachment IS NULL';
    } else return fail(res, 400, 'Неверный шаг.');

    await req.pickupDb.query('UPDATE pickups SET ' + assignment + ',last_message=$4 ' +
      'WHERE id=$1 AND telegram_id=$2 AND client_id=$3 AND number IS NULL AND last_message<$4 AND ' + condition,
    [id, telegramId, req.pickupClient.id, messageId, ...values]);
    const { rows: [draft] } = await req.pickupDb.query(
      'SELECT ' + fields + ' FROM pickups WHERE id=$1 AND telegram_id=$2 AND client_id=$3 AND number IS NULL', [id,telegramId,req.pickupClient.id]);
    res.json({ draft: draft ?? null });
  });

  router.post('/edit', async (req, res) => {
    const { id, telegramId, revision } = req.body;
    if (!valid(id, uuid) || !valid(revision, idPattern)) return fail(res, 400, 'Неверная заявка.');
    const { rows: [draft] } = await req.pickupDb.query(
      'UPDATE pickups SET address=NULL,phone=NULL,file_name=NULL,attachment=NULL WHERE id=$1 AND telegram_id=$2 AND client_id=$3 AND number IS NULL AND last_message=$4 AND attachment IS NOT NULL RETURNING ' + fields,
      [id,telegramId,req.pickupClient.id,revision]);
    res.json({ draft: draft ?? null });
  });
  router.post('/submit', async (req, res) => {
    const { id, telegramId, revision } = req.body;
    if (!valid(id, uuid) || !valid(revision, idPattern)) return fail(res, 400, 'Неверная заявка.');
    const params = [id,telegramId,req.pickupClient.id,revision];
    const pool = req.pickupDb;
    const changed = await pool.query(
      "UPDATE pickups SET number=nextval('pickup_number'),submitted=now() WHERE id=$1 AND telegram_id=$2 AND client_id=$3 AND number IS NULL AND last_message=$4 AND address IS NOT NULL AND phone IS NOT NULL AND attachment IS NOT NULL RETURNING number", params);
    const row = changed.rows[0] ?? (await pool.query(
      'SELECT number FROM pickups WHERE id=$1 AND telegram_id=$2 AND client_id=$3 AND last_message=$4',params)).rows[0];
    if (!row?.number) return fail(res, 409, 'В заявке не хватает данных.');
    res.json(row);
  });
  router.use((_req, res) => fail(res, 404, 'Адрес не найден.'));
  return router;
}
