import { clean, inspectRows, money, MAX_ROWS } from './shared.js';
import { normalizeProductName } from './catalog.js';
import { setting } from './auth.js';

const testWords=/(?:^|[^а-я])тест(?:а|овый|овую|овое|е|ом)?(?![а-я])/u;
const build=/\b(?:make|create|prepare)\s+(?:an?\s+)?invoice\b|(?:сдел(?:ай|ать|аем)|созда(?:й|ть|шь)|оформ(?:и|ить|ишь)|подготов(?:ь|ить|ишь)|выстав(?:ь|ить|ишь)|состав(?:ь|ить|ишь)|собер(?:и|ет)|заполни).{0,55}счет(?![а-я])|^счет\s+(?:для|клиент)/u;
const scheme='Напишите количество и цену за единицу для каждой позиции. Например: «Упаковка 2 шт по 500 ₽; Доставка 1 услуга по 1 000 ₽».';
const stockField=(item,key)=>item.extra?.find(pair=>pair[0]===key)?.[1]??'';
const code=value=>String(value??'').trim().replace(/^0+(?=[0-9])/,'');
const validCode=value=>/^[1-9]\d{0,9}$/.test(code(value));
const stripMoney=value=>value.replace(/[ \u00a0\u202f]/gu,'');
const range='(?:[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+|[0-9]{1,10})(?:[,.][0-9]{1,2})?';
const amountPattern=new RegExp('(?:на сумму|итого|всего)\\s*('+range+')(?=\\s|[₽.!?]|$)','u');
const amountWithCurrency=new RegExp('(?:^|\\s)('+range+')\\s*(?:₽|руб(?:лей|ля|ль|\\.)?)(?![а-я])','u');
const rowPattern=new RegExp('^(.+?)\\s+(\\d{1,8}(?:[,.]\\d{1,6})?)\\s*([а-яa-z.]{1,18})?\\s*(?:по|[×*х])\\s*('+range+')\\s*(?:₽|руб(?:лей|ля|ль|\\.)?)?$','iu');
const cents=value=>{
  if(!value)return null;
  const [whole,fraction='']=stripMoney(value).split(/[,.]/u);
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
};
const qToken='(?:[0-9]{1,8}(?:[,.][0-9]{1,6})?|одна|один|одно|две|два|три|четыре|пять|шесть|семь|восемь|девять|десять)';
const wordQty={одна:'1',один:'1',одно:'1',две:'2',два:'2',три:'3',четыре:'4',пять:'5',шесть:'6',семь:'7',восемь:'8',девять:'9',десять:'10'};
const toQty=s=>wordQty[s.toLowerCase()]??s;
const currency='(?:₽|р\\.?|руб(?:лей|ля|ль|\\.)?)';
const perItem='(?:за (?:штуку|кажд(?:ую|ый|ое)|единицу|одну(?: штуку)?)|за шт\\.?|кажд(?:ая|ый|ое|ую))';
const totalWord='(?:общая(?: сумма)?|всего|итого|за (?:обе|оба|вс[её]))';
const before=new RegExp('^(.+?)\\s+('+qToken+')\\s+([а-яa-z.]{1,18})$','iu');
const after=new RegExp('^('+qToken+')\\s+(.+)$','iu');
function flexibleLine(piece){
  const per=new RegExp('^(.*?)\\s+(?:по|[×*х])\\s*('+range+')\\s*'+currency+'?$','iu').exec(piece)||
    new RegExp('^(.*?)\\s*[,—:]?\\s+('+range+')\\s*'+currency+'?\\s+'+perItem+'$','iu').exec(piece);
  const overall=new RegExp('^(.*?)\\s*[,—:]?\\s+'+totalWord+'\\s+('+range+')\\s*'+currency+'?$','iu').exec(piece)||
    new RegExp('^(.*?)\\s*[,—:]?\\s+('+range+')\\s*'+currency+'?\\s+'+totalWord+'$','iu').exec(piece);
  const a=per??overall;
  if(!a)return null;
  const prefix=a[1].trim().replace(/[,—:]+$/u,'').trim();
  const named=before.exec(prefix), qtyFirst=after.exec(prefix);
  const item=named?{name:named[1],qty:toQty(named[2]),unit:named[3]}:
    qtyFirst?{name:qtyFirst[2],qty:toQty(qtyFirst[1]),unit:'шт.'}:null;
  const line=item&&pendingLine({...item,amount:stripMoney(a[2])});
  return line?priceResolution(line,overall?'total':'unit')?.rows[0]??null:null;
}
function checkedRows(rows){
  const validity=inspectRows(rows);
  return Object.keys(validity.errors).length===0&&validity.total>0n?{rows,total:validity.total}:null;
}
function explicitRows(text,{firstLineOnly=false}={}) {
  const part=firstLineOnly?text:text.slice(text.indexOf(':')+1);
  const fragments=part.split(/[;\r\n]+|,(?=\s+\p{L})/u).map(piece=>piece.trim().replace(/[.!?]+$/u,'')).filter(Boolean);
  if(!fragments.length||fragments.length>30)return null;
  const rows=[];
  for(const piece of fragments) {
    const row=piece.match(rowPattern);
    if(row)rows.push({name:clean(row[1]),qty:row[2],unit:row[3]||'шт.',price:stripMoney(row[4])});
    else{
      const flexible=flexibleLine(piece);
      if(!flexible)return null;
      rows.push(flexible);
    }
  }
  return checkedRows(rows);
}
const uncertainPrice=new RegExp('^(.+?)\\s+([0-9]{1,8}(?:[,.][0-9]{1,6})?)\\s+([а-яa-z.]{1,18})\\s+('+range+')\\s*(?:₽|р\\.?|руб(?:лей|ля|ль|\\.)?)?\\s*[.!?]?$','iu');
const priceChoice=text=>{
  const label=text.trim().replace(/[.!?]+$/u,'');
  if(/^(?:(?:это|да|нет)[, ]+)*(?:общая(?: сумма)?(?: за (?:обе|оба|все))?|за (?:обе|оба|все)|всего|итого|сумма за все)$/u.test(label))return 'total';
  if(/^(?:(?:это|да|нет)[, ]+)*(?:за (?:штуку|одну(?: штуку)?|один|единицу|кажд(?:ую|ый|ое))|цена за (?:одну|штуку|единицу)|за 1(?: шт\.?)?|поштучно)$/u.test(label))return 'unit';
  return null;
};
function pendingLine(value){
  if(typeof value?.name!=='string'||typeof value.qty!=='string'||typeof value.unit!=='string'||typeof value.amount!=='string')return null;
  const {name,qty,unit,amount}=value;
  if(!clean(name)||name.length>240||!/^\d{1,8}(?:[,.]\d{1,6})?$/.test(qty)||Number(qty.replace(',','.'))<=0||
     !/^[а-яa-z.]{1,18}$/iu.test(unit)||!/^\d{1,10}(?:[,.]\d{1,2})?$/.test(amount)||cents(amount)<=0n)return null;
  return {name:clean(name),qty,unit,amount};
}
function priceResolution(line,choice){
  const entered=cents(line.amount);
  const [whole,fraction='']=line.qty.split(/[,.]/u);
  const scale=10n**BigInt(fraction.length);
  const quantity=BigInt(whole+fraction);
  if(choice==='total'&&(entered*scale)%quantity!==0n)return null;
  const each=choice==='total'?entered*scale/quantity:entered;
  if(each<=0n)return null;
  const row={name:line.name,qty:line.qty,unit:line.unit,price:money(each).replace(/\u202f/gu,'')};
  const verified=inspectRows([row]);
  return !Object.keys(verified.errors).length&&verified.total>0n?{rows:[row],total:verified.total}:null;
}
const question=(stage,message,context)=>({kind:'note',message:'Этап '+stage+'/3. '+message,context});
const pause=(message,client)=>question(client?2:1,message,{client,awaiting:'invoice-lines'});
const priceAsk=(line,client)=>question(3,money(cents(line.amount))+' ₽ — за единицу или за все '+line.qty+
  '? Напишите «за штуку» или «общая».',{client,awaiting:'invoice-price',invoiceLine:line});
function partialLine(piece){
  if(/[;\r\n]/u.test(piece)||/^(?:сколько|какой|куда|когда|почему|где)\s/u.test(piece))return null;
  const named=before.exec(piece.trim()), first=after.exec(piece.trim());
  const raw=named?{name:named[1],qty:toQty(named[2]),unit:named[3]}:
    first?{name:first[2],qty:toQty(first[1]),unit:'шт.'}:null;
  if(!raw||!/\p{L}/u.test(raw.name)||/[0-9₽]/u.test(raw.name)||/\b(?:руб|рублей)\b/u.test(raw.name))return null;
  return pendingLine({...raw,amount:'1'});
}
function statedPrice(text){
  const rules=[
    ['unit',new RegExp('^(?:по\\s+)?('+range+')\\s*'+currency+'?\\s+'+perItem+'$','iu')],
    ['unit',new RegExp('^по\\s+('+range+')\\s*'+currency+'?$','iu')],
    ['total',new RegExp('^(?:'+totalWord+')\\s+('+range+')\\s*'+currency+'?$','iu')],
    ['total',new RegExp('^('+range+')\\s*'+currency+'?\\s+'+totalWord+'$','iu')],
    [null,new RegExp('^('+range+')\\s*'+currency+'?$','iu')],
  ];
  for(const [type,rule] of rules){
    const match=rule.exec(text.trim());if(match)return {type,amount:stripMoney(match[1])};
  }
  return null;
}
export async function planInvoice(env,original,normalized,client,prior={}) {
  const starts=build.test(normalized) && !/^(?:(?:а|ну)\s+)?(?:как|где)\s/u.test(normalized) && !/скачать|исправить|удалить|копию|не (?:создавай|делай|выставляй|оформляй|готовь)/u.test(normalized);
  const collecting=prior.awaiting==='invoice-lines';
  const needClient=prior.awaiting==='invoice-client';
  const needAmount=prior.awaiting==='invoice-amount';
  const confirmPrice=prior.awaiting==='invoice-price';
  const active=collecting||needClient||needAmount||confirmPrice;
  if(active&&/^(?:отмена|отмени(?: счет)?|не надо(?: счет)?|передумал(?:а)?)[.!]?$/u.test(normalized))
    return {kind:'note',message:'Отменил подготовку счёта. Ничего не сохранил.',context:{}};
  const addingCode=(needClient||(collecting&&!validCode(prior.client)))&&/^\s*(?:№|#)?\s*\d{1,10}[!?.\s]*$/u.test(normalized);
  const pending=(confirmPrice||needAmount)?pendingLine(prior.invoiceLine):null;
  const replacement=!starts&&pending?statedPrice(normalized):null;
  const line=replacement&&pending?pendingLine({...pending,amount:replacement.amount}):pending;
  const choice=line?replacement?(replacement.type??(Number(line.qty.replace(',','.'))===1?'unit':null)):confirmPrice?priceChoice(normalized):null:null;
  const inline=starts?original.match(/клиент[а-яё]*\s*(?:№|#|номер)?\s*\d{1,10}\s*[,—]\s*(.+)$/iu)?.[1]:null;
  const held=needClient&&addingCode&&Array.isArray(prior.invoiceRows)&&prior.invoiceRows.length<=30?checkedRows(prior.invoiceRows):null;
  const rows=starts?(original.includes(':')?explicitRows(original):inline?explicitRows(inline,{firstLineOnly:true}):null):
    (collecting||confirmPrice||needAmount)?explicitRows(original,{firstLineOnly:true})??(choice?priceResolution(line,choice):null):held;
  const searchLine=starts?(original.includes(':')?original.slice(original.indexOf(':')+1).trim():inline):original.trim();
  const unclear=(collecting||starts||needAmount||confirmPrice)&&!rows&&searchLine?searchLine.match(uncertainPrice):null;
  const proposed=unclear?pendingLine({name:unclear[1],qty:unclear[2],unit:unclear[3],amount:stripMoney(unclear[4])}):null;
  const partial=!rows&&!proposed&&!replacement&&searchLine&&(starts||collecting||needAmount||confirmPrice)?partialLine(searchLine):null;
  if(!starts&&!rows&&!addingCode&&!proposed&&!partial&&!choice&&!replacement&&!(collecting&&testWords.test(normalized)&&amountWithCurrency.test(normalized)))return null;
  const requested=client||(addingCode?normalized.match(/\d+/u)?.[0]:active||/(?:этому\s+клиенту|для\s+него|для\s+нее|ему|ей)/u.test(normalized)?prior.client:null);
  if(!validCode(requested)){
    const message='Для какого клиента сделать счёт? Напишите его внутренний номер.';
    return rows?question(1,message,{awaiting:'invoice-client',invoiceRows:rows.rows}):pause(message);
  }
  const customer=code(requested);
  if(testWords.test(normalized)) {
    const total=cents((normalized.match(amountPattern)||normalized.match(amountWithCurrency))?.[1]);
    if(total===null||total<=0n)return pause('На какую сумму сделать тестовый счёт? Например: «тест на сумму 10 000 ₽».',customer);
    const catalog=JSON.parse(await setting(env.DB,'catalog')||'null');
    const items=(catalog?.products??[]).filter(item=>code(stockField(item,'Номер клиента'))===customer &&
      /^\d{1,12}$/u.test(stockField(item,'Остаток, шт.')) && Number(stockField(item,'Остаток, шт.'))>0 &&
      clean(item.name).length>0 && clean(item.name).length<=240).slice(0,500);
    if(!items.length)return pause('У клиента №'+customer+' нет товаров с указанным положительным остатком. Для теста возьмите клиента с товарами.',customer);
    const count=BigInt(items.length);
    if(total<count)return pause('Укажите сумму хотя бы '+money(count)+' ₽, чтобы на каждую тестовую позицию пришлось не меньше копейки.',customer);
    const testRows=items.map((item,index)=>{
      const part=total/count+(BigInt(index)<total%count?1n:0n);
      return {name:clean(item.name),qty:'1',unit:'шт.',price:money(part).replace(/\u202f/gu,'')};
    });
    return {kind:'invoice-form',message:'Подготовил тестовый счёт на '+money(total)+' ₽. Использовал по одной штуке из позиций с остатком и распределил сумму между ними. PDF будет с пометкой «Не для оплаты» и не попадёт в историю.',
      invoice:{test:true,clientNumber:customer,rows:testRows},context:{client:customer}};
  }
  if(proposed)return priceAsk(proposed,customer);
  if(partial)return question(3,'Сколько стоит «'+partial.name+'»? Можно написать «по 250 ₽» или «500 ₽ за всё».',
    {client:customer,awaiting:'invoice-amount',invoiceLine:partial});
  if(replacement&&!choice&&line)return priceAsk(line,customer);
  if(choice&&!rows)return question(3,'Не получается поставить точную цену за единицу до копейки. Укажите цену за штуку.',
    {client:customer,awaiting:'invoice-amount',invoiceLine:line});
  if(!rows)return pause(scheme,customer);
  const requestedTotal=cents(starts&&original.includes(':')?normalized.split(':',1)[0].match(amountPattern)?.[1]:null);
  if(requestedTotal!==null&&rows.total!==requestedTotal)
    return pause('По указанным позициям получается '+money(rows.total)+' ₽, а не '+money(requestedTotal)+' ₽. Проверьте количества или цены.',customer);
  const pg=Boolean(env.VERCEL||env.DATABASE_URL||env.POSTGRES_URL);
  const codeExpr=pg?"data::jsonb ->> 'code'":"json_extract(data, '$.code')";
  const {results}=await env.DB.prepare('SELECT id, name, '+codeExpr+' AS code FROM clients').all();
  const byCode=results.filter(item=>code(item.code)===customer);
  // Some existing clients were imported using only a number as the display name.
  // Never pick a differently numbered card or choose among duplicate matches.
  const matches=byCode.length?byCode:results.filter(item=>!code(item.code)&&/^\d{1,10}$/u.test(clean(item.name))&&code(item.name)===customer);
  if(matches.length!==1)return pause(matches.length?'Номер №'+customer+' указан у нескольких клиентов. Уточните номер в разделе «Клиенты».':'Не нашёл карточку клиента №'+customer+'. Сверьте номер в разделе «Клиенты».',customer);
  return {kind:'invoice-form',message:'Подготовил счёт на '+money(rows.total)+' ₽. Проверьте позиции и нажмите «Сохранить и скачать PDF».',
    invoice:{test:false,clientNumber:customer,clientId:matches[0].id,rows:rows.rows},context:{client:customer}};
}

export function invoiceStockRow(name,stock,quantity) {
  const amount=quantity??stock;
  // Same upper bound as the existing document editor uses.
  return /^\d{1,10}$/u.test(amount)&&Number(amount)>0
    ? {name:clean(name),unit:'шт.',qty:String(Number(amount)),price:''}:null;
}
const normalizeName=value=>normalizeProductName(value).toLocaleLowerCase('ru').replaceAll('ё','е');
export async function planInvoiceItems(env,original,normalized,client,prior={},activeClient) {
  const operation=normalized.match(/^(?:(?:а|ну|тогда|так|можешь|пожалуйста|давай)[, ]+)*(?:добавь|добавить|вставь|вставить|закинь|перенеси|перенести)(?![а-я])\s*(.*)$/u);
  const expecting=prior.awaiting==='invoice-items';
  const reply=expecting&&normalized.match(/^(?:№|#)?\s*(\d{1,10})[!.?]?$/u);
  if(!operation&&!reply)return null;
  const text=operation?.[1]??'';
  const qtyOverride=text.match(/(?:^|\s)(?:по\s+)?([1-9]\d{0,9})\s*(?:шт(?:ук[аи]?)?\.?|единиц[а-я]*)(?![а-я])/u);
  const targetText=qtyOverride?text.slice(0,qtyOverride.index)+text.slice(qtyOverride.index+qtyOverride[0].length):text;

  if(operation&&!/товар|позици|строк|счет|документ/u.test(text) &&
      !/^(?:это|их|все|вот эти)[?.!\s]*$/u.test(text)&&!(prior.stockSelection&&!text))return null;
  if(operation&&/нового клиента|карточк|в каталог|в реестр|заявк|забор/u.test(text))return null;
  const reference=Boolean(prior.stockSelection&&!text&&!reply)||/^(?:все\s+)?(?:их|эти|те|что нашел|это)(?:\s|[?.!]|$)/u.test(text);
  const customer=code(client||reply?.[1]||(reference?prior.client:null)||activeClient||prior.client);
  if(!validCode(customer))return {kind:'note',message:'Товары какого клиента добавить в счёт? Напишите его внутренний номер.',context:{awaiting:'invoice-items'}};
  const catalog=JSON.parse(await setting(env.DB,'catalog')||'null');
  const scope=reference&&code(prior.client)===customer&&prior.stockSelection&&typeof prior.stockSelection==='object'?prior.stockSelection:null;
  const sku=text.match(/(?:артикул[а-я]*|sku)\s*[№#: ]*([a-zа-я0-9_.\/-]{1,120})/iu)?.[1]??(typeof scope?.sku==='string'?scope.sku.slice(0,120):'');
  const quoted=original.match(/[«“"]([^»”"]{1,160})[»”"]/u)?.[1];
  const generic=reply||reference||/^(?:(?:в|к)\s+(?:новый\s+|текущий\s+)?(?:счет|документ)\s+)?(?:все(?:\s+|$)|(?:товары|позиции|строки)(?:\s|[?.!]|$))/u.test(text);
  const target=!quoted&&!generic&&!sku ? targetText
    .replace(/(?:клиент[а-я]*\s*(?:№|#|под\s+номером)?\s*\d{1,10})/u,' ')
    .replace(/(?:в|к)\s+(?:новый\s+|текущий\s+)?(?:счет|документ)(?![а-я])/u,' ')
    .replace(/^(?:товар|позицию)\s+/u,'').replace(/[?!.]+$/u,'').trim():'';
  if(!generic&&!quoted&&!sku&&(!target||/^(?:товар|позицию|строку)$/u.test(target)))
    return {kind:'note',message:'Какую позицию добавить? Укажите название товара или артикул.',context:{client:customer}};

  const terms=Array.isArray(scope?.product)?scope.product.filter(term=>typeof term==='string'&&/^[\p{L}\p{N}]{1,40}$/u.test(term)).slice(0,12):[];
  if(reference&&!scope)return {kind:'note',message:'Не вижу, какие позиции вы имеете в виду. Напишите номер клиента, название или артикул.'};
  const matches=(catalog?.products??[]).filter(item=>{
    if(code(stockField(item,'Номер клиента'))!==customer||!clean(item.name)||clean(item.name).length>240)return false;
    const name=normalizeName(item.name);
    if(sku&&normalizeName(item.sku)!==normalizeName(sku))return false;
    if((quoted||target)&&!name.includes(normalizeName(quoted||target)))return false;
    if(terms.length&&!terms.every(term=>name.includes(term)))return false;
    const stock=stockField(item,'Остаток, шт.');
    return /^\d{1,12}$/u.test(stock)&&Number(stock)>0;
  });
  if(!matches.length)return {kind:'note',message:'В каталоге не нашёл подходящих товаров клиента №'+customer+'. Ничего не добавил.',context:{client:customer}};
  if((quoted||target||sku)&&matches.length>1)return {kind:'note',message:'Нашёл несколько подходящих товаров. Укажите точное название или артикул; пока ничего не добавил.',context:{client:customer}};
  if(matches.length>MAX_ROWS)return {kind:'note',message:'Найдено больше '+MAX_ROWS+' строк. Уточните артикул или название товара.'};
  if(qtyOverride&&matches.some(item=>Number(qtyOverride[1])>Number(stockField(item,'Остаток, шт.'))))
    return {kind:'note',message:'Для части товаров указанное количество превышает остаток. Ничего не добавил.',context:{client:customer}};
  const rows=matches.map(item=>invoiceStockRow(item.name,stockField(item,'Остаток, шт.'),qtyOverride?.[1])).filter(Boolean);
  if(!rows.length)return {kind:'note',message:'Количество в каталоге не подходит для счёта. Ничего не добавил.'};
  return {kind:'invoice-items',message:'Нашёл позиции клиента №'+customer+': '+rows.length+'. Количество '+(qtyOverride?'взял из запроса':'взял из остатков каталога')+', цены не подставляю.',
    invoice:{add:true,clientNumber:customer,rows},context:{client:customer}};
}
