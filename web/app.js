import {bindLineItems} from './pickup-items.js';
import { createPickupView, waybillPayload } from './pickup.js';
import { renderClientCard } from './client-card.js';
import { describeHistory } from '../telegram/client-history.mjs';
import { historySource } from '../telegram/history-import.mjs';
import { createCatalog } from './catalog.js';
import { createWarehouse } from './warehouse.js';
import { assistantPanel, bindAssistant, resetAssistantHistory } from './assistant.js';
import { navigationMarkup, bindNavigation } from './navigation.js';
import { clean, columns, dateText, emptyRow, hasPosition, inspectRows, MAX_ROWS, money, parsePaste, TYPES } from '../src/shared.js';

const app=document.querySelector('#app');
const dialog=document.querySelector('#dialog');
const notice=document.querySelector('#notice');
const routes={new:'Новый документ',pickup:'Забор товара',history:'История',clients:'Клиенты',catalog:'Каталог товаров',suppliers:'Поставщики',warehouse:'Склад',movements:'Движения',org:'Реквизиты ИП'};
const clientFields={name:'Имя и фамилия',code:'Внутренний номер',address:'Адрес'};
const orgFields={name:'Наименование ИП',inn:'ИНН',address:'Адрес',bank:'Банк',bik:'БИК',account:'Расчётный счёт',correspondent:'Корреспондентский счёт'};
const routeFromHash=()=>{
  const route=location.hash.slice(1);
  return Object.hasOwn(routes,route)?route:'new';
};
const escape = value => String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const icons={
  client:'<span class="client-profile-icon" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.15"/><path d="M5.25 19v-1.1a4.6 4.6 0 0 1 4.6-4.6h4.3a4.6 4.6 0 0 1 4.6 4.6V19"/></svg></span>',
  download:'<svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v8m-3-3 3 3 3-3M2.5 10.5v3h11v-3"/></svg>',
  close:'<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="m4 4 8 8m0-8-8 8"/></svg>',
  down:'<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>',
};
const brandImage=new URL('./mark.svg',import.meta.url).href;
const brand='<img src="'+brandImage+'" width="36" height="36" alt=""> <span>Фулфилмент</span>';
const freshRows = () => Array.from({length:3},emptyRow);
const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const newDraft = () => ({
  type:'invoice',clientId:'',number:'',date:today(),basis:'',waybillNumber:'',waybillDate:'',deadline:'',
  requestKey:crypto.randomUUID(),rows:freshRows(),
});
let draft=newDraft();
let desk={clients:[],org:null,numbers:{invoice:'001',act:'001'}};
let page='';
let dirty=false;
let previewRevision='';
let previewUrl='';
let issueBusy=false;
let pdfEpoch=0;
let fieldErrors={};
let timer;
let sessionActive=false;
let historyRows=[];
let loginFlow='';
let roleLogin=false;

function showNotice(message) {
  notice.textContent=message;
  notice.hidden=false;
  clearTimeout(timer);
  timer=setTimeout(()=>{notice.hidden=true;},3900);
}

async function api(path,method='GET',data) {
  const options={method};
  if(method!=='GET') {
    options.headers={'Content-Type':'application/json'};
    options.body=JSON.stringify(data || {});
  }
  const resp=await fetch(path,options);
  const type=resp.headers.get('Content-Type') || '';
  if(type.startsWith('application/pdf')) return resp;
  if(!type.includes('application/json')) throw {error:'Сервер недоступен. Попробуйте ещё раз.'};
  const result=await resp.json();
  if(!resp.ok) {
    if(resp.status===401 && sessionActive && !['/api/login','/api/password'].includes(path)) {
      sessionActive=false;
      if(dialog.open) dialog.close();
      renderAuth();
    }
    throw result;
  }
  return result;
}

function msg(error) {return error?.error || 'Возникла ошибка. Попробуйте ещё раз.';}
function field(name,label,value='',options={}) {
  const type=options.type || 'text';
  const id=(options.prefix || '')+name;
  const input='<input class="input'+(options.numeric?' num':'')+(type==='date'&&!value?' is-empty':'')+'" id="'+id+'" name="'+name+'" type="'+type+'" value="'+escape(value)+
    '" autocomplete="'+(options.autocomplete || 'off')+'"'+(options.numeric?' inputmode="numeric" spellcheck="false"':'')+
    (options.placeholder?' placeholder="'+escape(options.placeholder)+'"':'')+
    (options.max?' maxlength="'+options.max+'"':'')+
    (options.required?' required':'')+' aria-describedby="'+id+'-error">';
  const control=type==='date'?'<div class="date-control">'+input+'</div>':input;
  return '<div class="field '+(options.className || '')+'"><label for="'+id+'">'+label+'</label>'+
    control+'<span id="'+id+'-error" class="error" hidden></span></div>';
}
function button(text,opts={}) {
  return '<button type="'+(opts.type || 'button')+'" class="btn '+(opts.className || '')+'"'+
    (opts.id?' id="'+opts.id+'"':'')+'>'+ (opts.icon ? icons[opts.icon] : '')+text+'</button>';
}

function setFormErrors(root,errors) {
  root.querySelectorAll('input,button[name]').forEach(control=>{
    const help=root.querySelector('#'+CSS.escape(control.id)+'-error');
    if(!help) return;
    const message=errors[control.name] || '';
    if(message) control.setAttribute('aria-invalid','true');
    else control.removeAttribute('aria-invalid');
    help.hidden=!message;
    help.textContent=message;
  });
}
function displayError(element,message) {
  element.textContent=message || '';
  element.hidden=!message;
}
function clearFieldOnInput(form) {
  form.addEventListener('input',event=>{
    const input=event.target;
    const help=input.id && form.querySelector('#'+CSS.escape(input.id)+'-error');
    if(help && input.getAttribute('aria-invalid')) {
      help.hidden=true;
      input.removeAttribute('aria-invalid');
    }
  });
}
const formData=form=>Object.fromEntries(new FormData(form));
async function loading(control,label,callback) {
  const content=control.innerHTML;
  control.disabled=true;
  control.textContent=label;
  try {return await callback();}
  finally {control.innerHTML=content;control.disabled=false;}
}

function renderAuth(mode='login',token='') {
  resetAssistantHistory();
  loginFlow=mode;
  document.title='Фулфилмент — вход';
  const password=field('password',mode==='first'||mode==='reset'?'Новый пароль':'Пароль','',{type:'password',max:128,required:true,autocomplete:roleLogin?'off':mode==='login'?'current-password':'new-password'});
  const current=field('current','Временный пароль','',{type:'password',max:128,required:true,autocomplete:'current-password'});
  const email=field('email','Почта восстановления','',{type:'email',max:254,required:true,autocomplete:'email'});
  const content={
    login:['',password,'Войти',roleLogin?null:'Забыли пароль?'],
    first:['<h2>Смените временный пароль</h2><p class="muted">Введите новый пароль от 12 символов.</p>',current+password,'Сменить пароль','Выйти'],
    recover:['<h2>Восстановление пароля</h2>',email,'Отправить ссылку','Вернуться ко входу'],
    reset:['<h2>Новый пароль</h2><p class="muted">Введите пароль от 12 символов.</p>',password,'Сохранить пароль','Вернуться ко входу'],
  }[mode];
  app.innerHTML='<main id="main" class="auth-shell"><section class="auth" aria-label="Вход в Фулфилмент"><h1><span class="brand">'+brand+'</span></h1>'+
    content[0]+'<form id="auth-form">'+content[1]+'<p class="error" role="status" id="auth-error" hidden></p>'+
    button(content[2],{type:'submit',className:'primary'})+'</form>'+(content[3]?button(content[3],{id:'auth-back',className:'flat'}):'')+'</section></main>';
  const form=document.querySelector('#auth-form');
  const error=document.querySelector('#auth-error');
  document.querySelector('#auth-back')?.addEventListener('click',async()=>{
    if(mode==='first') {
      try {await api('/api/logout','POST');}
      catch(problem) {displayError(error,msg(problem));return;}
      sessionActive=false;
    }
    renderAuth(mode==='login'?'recover':'login');
  });
  form.onsubmit=event=>{
    event.preventDefault();
    loading(event.submitter,'Подождите…',async()=>{
      displayError(error,'');
      try {
        const path={login:'/api/login',first:'/api/password',recover:'/api/reset-request',reset:'/api/reset-password'}[mode];
        const result=await api(path,'POST',{...formData(form),token});
        if(mode==='recover') {
          renderAuth();
          showNotice('Письмо отправлено. Проверьте почту.');
          return;
        }
        sessionActive=true;
        if(result.first) renderAuth('first');
        else await openDesk(result.role);
      } catch(problem) {displayError(error,msg(problem));}
    });
  };
}

async function openDesk(role) {
  loginFlow='';
  desk=await api('/api/workspace');
  desk.canManagePickups=role==='management';
  draft=newDraft();
  draft.number=desk.numbers.invoice;
  dirty=false;
  fieldErrors={};
  const target=routeFromHash();
  history.replaceState(null,'','#'+target);
  openPage(target);
}
const catalog=createCatalog({api,dialog,openDialog,escape,field,button,displayError,msg,showNotice});
const warehouse=createWarehouse({api,dialog,openDialog,escape,field,button,displayError,msg,loading,showNotice});
const pickups=createPickupView({api,dialog,openDialog,escape,field,button,displayError,msg,loading,showNotice,getClients:()=>desk.clients});

function openPage(target) {
  page=Object.hasOwn(routes,target)?target:'new';
  document.title=routes[page]+' — Фулфилмент';
  app.innerHTML='<div class="shell">'+navigationMarkup(brand,routes,page)+
    '<main id="main" class="work'+(page==='new'?' document-work':'')+'" tabindex="-1"><header class="page-head"><div><h1>'+routes[page]+'</h1>'+
    '</div></header><div id="view"></div></main>'+assistantPanel()+'</div>';
  const menu=bindNavigation(app);
  bindAssistant(app,api,escape,receiveAssistantInvoice,assistantActiveClient);
  const requestLogout=()=>{
    menu.close();
    if(dirty) {
      openDialog('Выйти из Фулфилмента?', '<p class="muted">Несохранённые позиции и поля документа будут потеряны.</p>'+
        '<div class="form-actions">'+button('Продолжить работу',{id:'keep-working'})+button('Выйти',{id:'exit-desk',className:'primary'})+'</div>');
      dialog.querySelector('#keep-working').onclick=()=>dialog.close();
      dialog.querySelector('#exit-desk').onclick=logout;
    } else logout();
  };
  app.querySelectorAll('[data-logout]').forEach(button=>button.onclick=requestLogout);
  if(page==='new') renderEditor();
  if(page==='pickup') pickups.render(document.querySelector('#view'),desk.canManagePickups);
  if(page==='history') renderHistory();
  if(page==='clients') renderClients();
  if(page==='catalog') catalog.render(document.querySelector('#view'));
  if(page==='suppliers') renderSuppliers();
  if(page==='warehouse'||page==='movements') warehouse.render(document.querySelector('#view'),desk.canManagePickups,page==='movements');
  if(page==='org') renderOrg();
}
async function renderSuppliers(){
  const view=document.querySelector('#view');
  view.innerHTML='<section class="subpage" aria-label="Список поставщиков"><div class="list-toolbar">'+field('supplier-filter','Поиск поставщика','',{placeholder:'Название, контакт или телефон…'})+(desk.canManagePickups?button('Добавить поставщика',{id:'new-supplier',className:'primary'}):'')+'</div><p id="supplier-status" role="status" class="muted">Загрузка поставщиков…</p><div class="table-viewport" tabindex="0" role="region" aria-label="Таблица поставщиков"><table class="list"><thead><tr><th>Название</th><th>Контакт</th><th>Телефон</th><th>Почта</th><th>Действие</th></tr></thead><tbody></tbody></table></div></section>';
  const search=view.querySelector('#supplier-filter'),rows=view.querySelector('tbody'),status=view.querySelector('#supplier-status');
  let suppliers=[];
  const filter=()=>{
    const q=search.value.trim().toLocaleLowerCase('ru');
    const visible=suppliers.filter(s=>[s.name,s.contact,s.phone,s.email].join(' ').toLocaleLowerCase('ru').includes(q));
    rows.innerHTML=visible.length?visible.map(s=>'<tr><td>'+escape(s.name)+(s.active===0?' <small class="muted">Архив</small>':'')+'</td><td>'+escape(s.contact||'—')+'</td><td>'+escape(s.phone||'—')+'</td><td>'+escape(s.email||'—')+'</td><td>'+(desk.canManagePickups?'<button type="button" class="btn" data-supplier="'+escape(s.id)+'">Редактировать</button>':'—')+'</td></tr>').join(''):'<tr><td colspan="5" class="empty">'+(q?'Поставщик не найден.':'Поставщиков пока нет.')+'</td></tr>';
  };
  async function refresh(){
    try {const response=await api('/api/warehouse/suppliers');if(!view.isConnected)return;suppliers=response.suppliers;status.hidden=true;filter();}
    catch(e){if(!view.isConnected)return;status.hidden=false;status.textContent=msg(e);}
  }
  function edit(item){
    const labels={name:'Название поставщика',contact:'Контактное лицо',phone:'Телефон',email:'Почта',notes:'Примечание'};
    openDialog(item?'Редактировать поставщика':'Добавить поставщика','<form>'+Object.entries(labels).map(([key,label])=>field(key,label,item?.[key],{prefix:'supplier-',required:key==='name',type:key==='email'?'email':key==='phone'?'tel':'text',max:{name:180,contact:120,phone:60,email:180,notes:1000}[key]})).join('')+(item?'<label><input type="checkbox" name="archived" '+(item.active===0?'checked':'')+'> В архиве</label>':'')+'<p class="error" role="status" hidden></p><div class="form-actions">'+button('Сохранить поставщика',{type:'submit',className:'primary'})+'</div></form>');
    const form=dialog.querySelector('form');
    form.onsubmit=event=>{event.preventDefault();const record=Object.fromEntries(new FormData(form));if(item)Object.assign(record,{id:item.id,revision:item.revision,active:record.archived?0:1});loading(event.submitter,'Сохранение…',async()=>{try{await api('/api/warehouse/suppliers','POST',record);dialog.close();showNotice('Поставщик сохранён.');await refresh();}catch(e){displayError(form.querySelector('p.error'),msg(e));}});};
  }
  search.oninput=filter;
  view.querySelector('#new-supplier')?.addEventListener('click',()=>edit(null));
  rows.onclick=event=>{const control=event.target.closest('[data-supplier]');if(control){const item=suppliers.find(s=>s.id===control.dataset.supplier);if(item)edit(item);}};
  await refresh();
}
async function logout() {
  try {
    await api('/api/logout','POST');
    if(dialog.open) dialog.close();
    sessionActive=false;
    dirty=false;
    draft=newDraft();
    history.replaceState(null,'',location.pathname);
    renderAuth();
  } catch(problem) {showNotice(msg(problem));}
}
window.addEventListener('hashchange',()=>{if(sessionActive && loginFlow!=='first') openPage(routeFromHash());});
document.querySelector('.skip').onclick=event=>{
  event.preventDefault();
  const main=document.querySelector('#main');
  main.tabIndex=-1;
  main.focus();
};
matchMedia('(min-width:768px)').addEventListener('change',event=>{
  if(event.matches) document.querySelector('#navigation[open]')?.close();
});
window.addEventListener('beforeunload',event=>{
  if(dirty && sessionActive) {event.preventDefault();event.returnValue='';}
});

function invalidate() {
  dirty=true;
  pdfEpoch++;
  draft.requestKey=crypto.randomUUID();
  previewRevision='';
}

const invoiceClientCode=value=>String(value??'').trim().replace(/^0+(?=[0-9])/,'');
function assistantActiveClient(){
  return draft.testInvoice?draft.assistantClientNumber:desk.clients.find(client=>client.id===draft.clientId)?.code;
}
function appendAssistantItems(invoice,assistant) {
  if(issueBusy)return 'Дождитесь сохранения текущего документа, затем добавьте позиции.';
  if(draft.type!=='invoice')return 'Сейчас открыт акт. Выберите «Счёт на оплату», чтобы добавить позиции в счёт.';
  const client=invoiceClientCode(invoice.clientNumber);
  if(!/^[1-9]\d{0,9}$/.test(client))return 'Не удалось определить номер клиента. Ничего не добавил.';
  if((draft.clientId||draft.testInvoice)&&invoiceClientCode(assistantActiveClient())!==client)
    return 'В открытом счёте выбран другой клиент. Чтобы не смешивать товары, я ничего не добавил.';
  const rows=Array.isArray(invoice.rows)?invoice.rows.filter(row=>clean(row?.name)&&clean(row.name).length<=240)
    .map(row=>({name:clean(row.name),unit:clean(row.unit).slice(0,18)||'шт.',
      qty:/^[1-9]\d{0,9}$/.test(clean(row.qty))?clean(row.qty):'',price:''})):[];
  if(!rows.length)return 'Нет позиций для добавления.';
  if(draft.rows.filter(hasPosition).length+rows.length>MAX_ROWS)return 'Позиции не добавлены: в счёте может быть не больше '+MAX_ROWS+' строк.';
  const cards=desk.clients.filter(item=>invoiceClientCode(item.code)===client);
  if(!draft.clientId&&!draft.testInvoice&&cards.length===1) draft.clientId=cards[0].id;
  assistant.close();
  if(page!=='new'){history.replaceState(null,'','#new');openPage('new');}
  else renderEditor();
  addPositions(rows);
  showNotice('Добавлено позиций: '+rows.length+'. '+(!draft.clientId&&!draft.testInvoice?'Выберите клиента и укажите цены.':'Проверьте количество и укажите цены.'));
  return true;
}
function receiveAssistantInvoice(invoice,assistant) {
  if(invoice?.add===true)return appendAssistantItems(invoice,assistant);
  if(issueBusy) return showNotice('Дождитесь сохранения текущего документа.');
  const checked=inspectRows(Array.isArray(invoice?.rows)?invoice.rows:[]);
  if(!checked.rows.length||checked.rows.length>MAX_ROWS||Object.keys(checked.errors).length||
      (!invoice.test&&!desk.clients.some(client=>client.id===invoice.clientId)))
    return showNotice('Не удалось заполнить счёт. Проверьте карточку клиента и обновите страницу.');
  const fill=()=>{
    draft={...newDraft(),number:invoice.test?'001':desk.numbers.invoice,clientId:invoice.test?'':invoice.clientId,
      testInvoice:invoice.test===true,assistantClientNumber:String(invoice.clientNumber??''),
      basis:invoice.test?'Тестовый счёт. Не для оплаты.':'',
      rows:checked.rows.map(({name,qty,unit,price})=>({name,qty,unit,price}))};
    fieldErrors={};
    invalidate();
    history.replaceState(null,'','#new');
    openPage('new');
    document.querySelector('#main')?.focus();
    showNotice('Счёт заполнен в разделе «Новый документ».');
  };
  assistant.close();
  if(!dirty) return fill();
  openDialog('Заменить текущий документ?', '<p class="muted">В форме уже есть несохранённые изменения. Можно оставить их или загрузить счёт от ассистента.</p>'+
    '<div class="form-actions">'+button('Оставить текущий',{id:'keep-invoice'})+
    button('Загрузить счёт от ассистента',{id:'replace-invoice',className:'primary'})+'</div>');
  dialog.querySelector('#keep-invoice').onclick=()=>dialog.close();
  dialog.querySelector('#replace-invoice').onclick=()=>{dialog.close();fill();};
}

function renderEditor() {
  const view=document.querySelector('#view');
  const test=draft.testInvoice===true;
  const client=desk.clients.find(item=>item.id===draft.clientId);
  view.innerHTML='<div class="grid"><section class="editor" aria-label="Поля документа">'+
    (test?'<p class="note"><strong>Тестовый счёт. Не для оплаты.</strong> PDF не попадёт в историю. '+button('Начать новый документ',{id:'end-test'})+'</p>':'')+
    (!desk.org&&!test?'<p class="note">Перед выпуском заполните <a href="#org">реквизиты ИП</a>.</p>':'')+
    '<form class="docform" id="docform" autocomplete="off"><div class="first-fields"><fieldset class="field"><legend>Тип документа</legend><div class="segmented">'+
    Object.entries(TYPES).map(([value,label])=>'<label><input type="radio" name="type" value="'+value+'"'+(draft.type===value?' checked':'')+(test?' disabled':'')+'><span>'+label+'</span></label>').join('')+
    '</div></fieldset><div class="field"><span class="field-label" id="client-label">Клиент</span><button class="choose" type="button" id="clientId" name="clientId" aria-labelledby="client-label client-value" aria-describedby="clientId-error"'+(test?' disabled':'')+'>'+
    '<span id="client-value">'+escape(test?'Тестовый клиент №'+draft.assistantClientNumber:client?client.name:'Выбрать клиента')+'</span>'+icons.down+'</button><span id="clientId-error" class="error" hidden></span></div></div>'+
    '<div class="meta-fields">'+field('number','Номер',draft.number,{numeric:true,max:20})+field('date','Дата',draft.date,{type:'date'})+
    field('basis','Основание',draft.basis,{className:'basis',placeholder:'Например, ФБС',max:240})+'</div>'+
    (draft.type==='invoice'?'<div class="invoice-fields">'+field('waybillNumber','Номер накладной',draft.waybillNumber,{max:50,placeholder:'При наличии'})+
      field('waybillDate','Дата накладной',draft.waybillDate,{type:'date'})+field('deadline','Срок оплаты',draft.deadline,{type:'date'})+'</div>':'')+
    '</form><div class="table-head"><h2 id="positions-title">Позиции</h2><div class="table-tools">'+
    button('Вставить из таблицы',{id:'paste'})+button('Добавить строку',{id:'add-row'})+button('Импорт файла',{id:'import-file'})+button('Выбрать из каталога',{id:'pick-catalog'})+'</div></div>'+
    '<div class="table-viewport" tabindex="0" role="region" aria-labelledby="positions-title"><table class="positions"><colgroup><col class="idx"><col><col class="qty"><col class="unit"><col class="price"><col class="sum"><col class="remove"></colgroup>'+
    '<thead><tr><th scope="col">№</th>'+columns.map(item=>'<th scope="col"'+(['qty','price'].includes(item.key)?' class="right"':'')+'>'+item.label+'</th>').join('')+
    '<th scope="col" class="right">Сумма, ₽</th><th scope="col"><span class="visually-hidden">Удаление строки</span></th></tr></thead><tbody id="positions"></tbody></table></div>'+
    '<div class="table-foot"><div><p>Вставьте строки из Excel или Google Таблиц.</p><p id="rows-error" class="error" role="status" hidden></p></div><p id="row-count"></p></div></section>'+
    '<aside class="summary" aria-label="Итог документа"><div class="summary-label"><span>'+ (draft.type==='invoice'?'К оплате':'Стоимость работ') +'</span><small>RUB</small></div><output id="total" class="total num">0,00 ₽</output>'+
    '<p class="tax-label">Без налога (НДС)</p><div class="summary-actions">'+button('Предпросмотр',{id:'preview'})+
    button(test?'Скачать тестовый PDF':'Сохранить и скачать PDF',{id:'issue',className:'primary',icon:'download'})+'</div><p class="error" id="doc-error" role="status" hidden></p></aside></div>';
  const form=document.querySelector('#docform');
  setFormErrors(form,fieldErrors);
  form.onsubmit=event=>event.preventDefault();
  form.addEventListener('input',event=>{
    const key=event.target.name;
    if(!key || key==='type') return;
    draft[key]=event.target.value;
    if(event.target.type==='date') event.target.classList.toggle('is-empty',!draft[key]);
    displayError(document.querySelector('#doc-error'),'');
    delete fieldErrors[key];
    setFormErrors(form,fieldErrors);
    invalidate();
  });
  form.addEventListener('change',event=>{
    if(event.target.name!=='type') return;
    draft.type=event.target.value;
    draft.number=desk.numbers[draft.type];
    fieldErrors={};
    invalidate();
    renderEditor();
    document.querySelector('input[name="type"]:checked').focus();
  });
  document.querySelector('#clientId').onclick=()=>clientPicker();
  const endTest=document.querySelector('#end-test');
  if(endTest) endTest.onclick=()=>{
    draft={...newDraft(),number:desk.numbers.invoice};dirty=false;fieldErrors={};previewRevision='';pdfEpoch++;
    renderEditor();
  };
  document.querySelector('#paste').onclick=()=>pasteDialog();
  document.querySelector('#import-file').onclick=importDialog;
  document.querySelector('#pick-catalog').onclick=()=>catalog.pick(addPositions);
  document.querySelector('#add-row').onclick=()=>{
    if(draft.rows.length>=MAX_ROWS) return showNotice('Максимум '+MAX_ROWS+' строк.');
    draft.rows.push(emptyRow());
    invalidate();
    renderRows();
    document.querySelector('#name-'+(draft.rows.length-1)).focus();
  };
  document.querySelector('#preview').onclick=event=>produce(false,event.currentTarget);
  document.querySelector('#issue').onclick=event=>produce(true,event.currentTarget);
  renderRows();
}

function renderRows() {
  const tbody=document.querySelector('#positions');
  if(!tbody) return;
  tbody.innerHTML=draft.rows.map((row,index)=>'<tr><td class="num">'+(index+1)+'</td>'+
    columns.map(column=>{
      const key=column.key;
      const id=key+'-'+index;
      const number=key==='qty'||key==='price';
      return '<td><input id="'+id+'" name="'+id+'" data-key="'+key+'" data-index="'+index+'" class="cell'+(number?' right num':'')+
        '" value="'+escape(row[key])+'" placeholder="'+column.placeholder+'" aria-label="'+column.label+', строка '+(index+1)+
        '" aria-describedby="'+id+'-error" spellcheck="false"'+(number?' inputmode="decimal"':'')+'><span class="error cell-error" id="'+id+'-error" hidden></span></td>';
    }).join('')+'<td class="right num sum-cell" id="sum-'+index+'">—</td><td><button class="icon-btn" type="button" data-remove="'+index+
    '" aria-label="Удалить строку '+(index+1)+'">'+icons.close+'</button></td></tr>').join('');
  tbody.oninput=event=>{
    const node=event.target;
    if(!node.dataset.key) return;
    draft.rows[Number(node.dataset.index)][node.dataset.key]=node.value;
    delete fieldErrors.rows;
    displayError(document.querySelector('#doc-error'),'');
    invalidate();
    updateAmounts();
  };
  tbody.onpaste=event=>{
    const value=event.clipboardData?.getData('text/plain') || '';
    if(!value.includes('\t')) return;
    event.preventDefault();
    try {addPasted(value);}
    catch(problem){pasteDialog(value,problem.message);}
  };
  tbody.onclick=event=>{
    const target=event.target.closest('button[data-remove]');
    if(!target) return;
    const index=Number(target.dataset.remove);
    const removed=draft.rows.splice(index,1)[0];
    const hadData=hasPosition(removed);
    const replaced=!draft.rows.length;
    if(replaced) draft.rows.push(emptyRow());
    invalidate();
    renderRows();
    document.querySelector('#name-'+Math.min(index,draft.rows.length-1))?.focus();
    if(hadData) {
      const expected=pdfEpoch;
      notice.replaceChildren(document.createTextNode('Строка удалена. '));
      const undo=document.createElement('button');
      undo.className='btn';
      undo.type='button';
      undo.textContent='Отменить';
      undo.onclick=()=>{
        if(pdfEpoch===expected) {
          if(replaced) draft.rows.splice(0,1);
          draft.rows.splice(index,0,removed);
          invalidate();
          renderRows();
          document.querySelector('#name-'+index)?.focus();
          showNotice('Строка восстановлена.');
        }
      };
      notice.append(undo);
      notice.hidden=false;
      clearTimeout(timer);
      timer=setTimeout(()=>{notice.hidden=true;},5000);
    }
  };
  updateAmounts();
}
function updateAmounts(serverErrors={}) {
  const view=document.querySelector('#positions');
  if(!view) return;
  const {rows,errors,total}=inspectRows(draft.rows);
  const amounts=new Map(rows.map(row=>[row.index,row.cents]));
  view.querySelectorAll('input').forEach(cell=>{
    const {index,key}=cell.dataset;
    const message=serverErrors[index]?.[key] || errors[index]?.[key];
    const helper=document.getElementById(cell.id+'-error');
    if(message) cell.setAttribute('aria-invalid','true');
    else cell.removeAttribute('aria-invalid');
    displayError(helper,message);
  });
  draft.rows.forEach((row,index)=>{
    const amount=document.querySelector('#sum-'+index);
    amount.textContent=amounts.has(index)?money(amounts.get(index)):'—';
  });
  document.querySelector('#total').textContent=money(total)+' ₽';
  document.querySelector('#row-count').textContent='Позиций к расчёту: '+rows.length;
  const invalid=Object.keys(errors).length>0 || Object.keys(serverErrors).length>0;
  document.querySelector('#preview').disabled=issueBusy || invalid;
  document.querySelector('#issue').disabled=issueBusy || invalid;
  displayError(document.querySelector('#rows-error'),invalid?'Исправьте ошибки в позициях, чтобы продолжить.':fieldErrors.rows);
  return invalid;
}
function addPasted(value) {
  addPositions(parsePaste(value));
}
function addPositions(rows) {
  const positions=draft.rows.filter(hasPosition);
  if(positions.length+rows.length>MAX_ROWS) throw Error('Максимум '+MAX_ROWS+' строк в документе.');
  draft.rows=[...positions,...rows];
  invalidate();
  delete fieldErrors.rows;
  if(dialog.open) dialog.close();
  renderRows();
  const problem=document.querySelector('#positions [aria-invalid="true"]');
  (problem || document.querySelector('#name-'+positions.length))?.focus();
  showNotice('Строк добавлено: '+rows.length+'.');
}
function pasteDialog(value='',error='') {
  openDialog('Вставить из таблицы','<form id="paste-form"><div class="field"><label for="paste-text">Строки из Excel или Google Таблиц</label>'+
    '<textarea class="input" id="paste-text" name="table" spellcheck="false" aria-describedby="paste-help paste-error">'+escape(value)+'</textarea>'+
    '<p class="muted" id="paste-help">Без заголовков используйте порядок: наименование, количество, единица измерения, цена.</p>'+
    '<p class="error" role="status" id="paste-error" hidden></p></div><div class="form-actions">'+button('Добавить позиции',{type:'submit',className:'primary'})+'</div></form>');
  displayError(dialog.querySelector('#paste-error'),error);
  dialog.querySelector('form').onsubmit=event=>{
    event.preventDefault();
    try {addPasted(dialog.querySelector('#paste-text').value);}
    catch(problem){displayError(dialog.querySelector('#paste-error'),problem.message);}
  };
  dialog.querySelector('textarea').focus();
}

function importDialog() {
  openDialog('Импорт файла','<form id="file-import"><div class="field"><label for="positions-file">Файл с позициями</label>'+
    '<input class="input file-input" id="positions-file" type="file" accept=".xlsx,.xls,.ods,.csv,.tsv" aria-describedby="file-help file-error">'+
    '<p class="muted" id="file-help">XLSX, XLS, ODS, CSV или TSV, до 8 МБ.</p></div>'+
    '<div class="field" id="sheet-field" hidden><label for="sheet-name">Лист</label><select class="input" id="sheet-name"></select></div>'+
    '<p class="muted" id="file-status" role="status" hidden></p>'+
    '<p class="error" id="file-error" role="status" hidden></p>'+
    '<div class="form-actions"><button type="submit" class="btn primary" disabled>Добавить позиции</button></div></form>');
  const form=dialog.querySelector('#file-import');
  const input=form.querySelector('#positions-file');
  const select=form.querySelector('#sheet-name');
  const submit=form.querySelector('[type=submit]');
  const status=form.querySelector('#file-status');
  const error=form.querySelector('#file-error');
  let fileTable;
  let rows;
  function showRows() {
    rows=null;
    submit.disabled=true;
    displayError(error,'');
    displayError(status,'');
    try {
      rows=fileTable.rows(select.value);
      const used=draft.rows.filter(row=>Object.values(row).some(value=>clean(value))).length;
      if(rows.length+used>MAX_ROWS) throw Error('Всего в документе может быть до '+MAX_ROWS+' строк. В файле: '+rows.length+'. Уже добавлено: '+used+'.');
      const invalid=Object.keys(inspectRows(rows).errors).length;
      displayError(status,'Строк к добавлению: '+rows.length+'.'+(invalid?' Понадобится проверить строк: '+invalid+'.':''));
      submit.disabled=false;
    } catch(problem) {displayError(error,problem.message);}
  }
  input.onchange=async()=>{
    const file=input.files[0];
    fileTable=null;
    rows=null;
    submit.disabled=true;
    displayError(error,'');
    displayError(status,file?'Читаем файл…':'');
    form.querySelector('#sheet-field').hidden=true;
    if(!file) return;
    try {
      const {readPositionsFile}=await import('./spreadsheet.js');
      const result=await readPositionsFile(file);
      if(!input.isConnected || input.files[0]!==file || !dialog.open) return;
      fileTable=result;
      select.replaceChildren(...result.names.map(name=>new Option(name,name)));
      form.querySelector('#sheet-field').hidden=result.names.length<2;
      showRows();
    } catch(problem) {
      if(!input.isConnected || input.files[0]!==file || !dialog.open) return;
      displayError(status,'');
      displayError(error,problem.message || 'Не удалось прочитать файл.');
    }
  };
  select.onchange=showRows;
  form.onsubmit=event=>{
    event.preventDefault();
    if(!rows || submit.disabled) return;
    try {addPositions(rows);}
    catch(problem){displayError(error,problem.message);}
  };
  input.focus();
}

function openDialog(title,content,kind='') {
  dialog.className=kind;
  dialog.innerHTML='<div class="dialog-inner"><header class="dialog-head"><h2 id="dialog-title">'+title+'</h2>'+
    '<button type="button" class="icon-btn" id="close-dialog" aria-label="Закрыть окно">'+icons.close+'</button></header>'+content+'</div>';
  dialog.querySelector('#close-dialog').onclick=()=>dialog.close();
  if(!dialog.open) dialog.showModal();
}
dialog.addEventListener('close',()=>{
  if(previewUrl && !dialog.open) {URL.revokeObjectURL(previewUrl);previewUrl='';}
});
let backdropPointer=false;
dialog.addEventListener('pointerdown',event=>{backdropPointer=event.target===dialog;});
dialog.addEventListener('click',event=>{if(backdropPointer && event.target===dialog) dialog.close();});
function clientRemoveButton(item,showText=false) {
  return '<button type="button" class="'+(showText?'btn':'icon-btn')+' client-remove" title="Удалить клиента" data-remove-client="'+item.id+'" aria-label="Удалить клиента '+escape(item.name)+'">'+(showText?'Удалить':icons.close)+'</button>';
}
function confirmClientDeletion(item,onDeleted,onCancel=()=>dialog.close()) {
  openDialog('Удалить клиента?', '<p class="muted">Клиент «'+escape(item.name)+'» будет удалён из списка. Выпущенные документы останутся в истории.</p>'+
    '<p class="error" role="status" hidden></p><div class="form-actions">'+button('Отмена',{id:'cancel-client-remove'})+
    button('Удалить',{id:'confirm-client-remove',className:'danger'})+'</div>');
  const cancel=dialog.querySelector('#cancel-client-remove');
  const confirm=dialog.querySelector('#confirm-client-remove');
  const error=dialog.querySelector('p.error');
  cancel.onclick=onCancel;
  cancel.focus();
  confirm.onclick=()=>loading(confirm,'Удаление…',async()=>{
    cancel.disabled=true;
    try {
      await api('/api/clients/remove','POST',{id:item.id});
      desk.clients=desk.clients.filter(client=>client.id!==item.id);
      if(draft.clientId===item.id) {
        draft.clientId='';
        delete fieldErrors.clientId;
        invalidate();
        if(page==='new') renderEditor();
      }
      if(confirm.isConnected && dialog.open) onDeleted();
      else if(page==='clients') renderClients();
      showNotice('Клиент удалён.');
    } catch(problem) {displayError(error,msg(problem));}
    finally {cancel.disabled=false;}
  });
}

function clientPicker(query='') {
  openDialog('Выбрать клиента',field('clientSearch','Имя, фамилия или внутренний номер',query,{placeholder:'Поиск клиента…'})+
    '<div class="results" id="client-results"></div><div class="form-actions">'+button('Добавить клиента',{id:'picker-add'})+'</div>');
  const search=dialog.querySelector('#clientSearch');
  const results=dialog.querySelector('#client-results');
  function filter() {
    const query=search.value.trim().toLocaleLowerCase('ru');
    const available=desk.clients.filter(item=>[item.name,item.code].join(' ').toLocaleLowerCase('ru').includes(query));
    results.innerHTML=available.length?available.map(item=>'<div class="client-picker-row"><button class="result" type="button" data-client="'+item.id+'"><strong>'+escape(item.name)+
      '</strong><small>'+(item.code?'№ '+escape(item.code):'')+(item.demo?' · Пример':'')+'</small></button>'+clientRemoveButton(item)+'</div>').join(''):
      '<p class="muted empty">'+(query?'Клиент не найден.':'Список клиентов пуст.')+'</p>';
  }
  results.onclick=event=>{
    const remove=event.target.closest('[data-remove-client]');
    if(remove) {
      const client=desk.clients.find(item=>item.id===remove.dataset.removeClient);
      const back=()=>clientPicker(search.value);
      if(client) confirmClientDeletion(client,back,back);
      return;
    }
    const item=event.target.closest('[data-client]');
    if(!item) return;
    selectClient(item.dataset.client);
  };
  search.oninput=filter;
  dialog.querySelector('#picker-add').onclick=()=>clientDialog(null,true);
  filter();
  search.focus();
}
function selectClient(id) {
  draft.clientId=id;
  delete fieldErrors.clientId;
  invalidate();
  dialog.close();
  renderEditor();
  document.querySelector('#clientId').focus();
}
function clientDialog(item,fromEditor=false) {
  openDialog(item?'Редактировать клиента':'Добавить клиента','<form><div class="client-grid">'+
    Object.entries(clientFields).map(([key,label])=>field(key,label,item?.[key],{prefix:'client-',numeric:key==='code',
      className:key==='name'||key==='address'?'full':'',max:{name:120,code:35,address:210}[key]})).join('')+
    '</div><p class="error" role="status" hidden></p><div class="form-actions">'+(fromEditor?button('К списку',{id:'back-to-picker'}):'')+
    (item && !fromEditor ? button('История клиента',{id:'client-history'}) : '')+
    button('Сохранить клиента',{type:'submit',className:'primary'})+'</div></form>');
  dialog.querySelector('#back-to-picker')?.addEventListener('click',()=>clientPicker());
  const form=dialog.querySelector('form');
  dialog.querySelector('#client-history')?.addEventListener('click',()=>showClientHistory({...item,...formData(form)}));
  clearFieldOnInput(form);
  form.onsubmit=event=>{
    event.preventDefault();
    const values=formData(form);
    const error=form.querySelector('p.error');
    setFormErrors(form,{});
    displayError(error,'');
    loading(event.submitter || form.querySelector('button[type="submit"]'),'Сохранение…',async()=>{
      try {
        const saved=await api('/api/clients','POST',{id:item?.id,...values});
        desk.clients=[...desk.clients.filter(client=>client.id!==saved.id),saved].sort((a,b)=>a.name.localeCompare(b.name,'ru'));
        if(fromEditor) selectClient(saved.id);
        else {dialog.close();renderClients();}
        showNotice('Клиент сохранён.');
      } catch(problem) {
        setFormErrors(form,problem.fields || {});
        displayError(error,problem instanceof TypeError?'Не удалось связаться с сервером. Проверьте подключение и повторите.':msg(problem));
        form.querySelector('[aria-invalid="true"]')?.focus();
      }
    });
  };
  dialog.querySelector('#client-name').focus();
}

async function showClientHistory(client,page=0,back=()=>clientDialog(client)) {
  openDialog('История клиента','<p>'+escape(client.name)+'</p><div id="client-history-content" role="region" aria-label="Записи истории">Загрузка…</div>'+
    '<div class="form-actions">'+button('К карточке',{id:'history-back'})+'</div>');
  dialog.querySelector('#history-back').onclick=back;
  const content=dialog.querySelector('#client-history-content');
  try {
    const history=await api('/api/pickups/clients/'+encodeURIComponent(client.id)+'/history?page='+page);
    if(!content.isConnected||!dialog.open) return;
    content.innerHTML=(history.entries.length?'<ol class="pickup-history">'+history.entries.map((entry,index)=>{
      const row=describeHistory(entry);
      const link=historySource(row.link);
      return '<li><time>'+escape(row.date)+'</time> · <strong>'+escape(row.heading)+'</strong><div>'+
        escape(row.source)+'</div>'+(row.details?'<div>'+escape(row.details)+'</div>':'')+
        (link?'<a rel="noopener noreferrer" target="_blank" href="'+escape(link)+'">Сообщение в Telegram</a>':'')+
        (desk.canManagePickups&&entry.source==='chat'&&entry.number==null?button('Проверить запись',{id:'check-history-'+index}):'')+'</li>';
    }).join('')+'</ol>':'<p class="muted">Записей пока нет.</p>')+
      '<div class="form-actions">'+(page?button('Предыдущие',{id:'history-prev'}):'')+
      (history.next!==null?button('Следующие',{id:'history-next'}):'')+'</div>';
    history.entries.forEach((entry,index)=>content.querySelector('#check-history-'+index)?.addEventListener('click',
      ()=>pickups.reviewRecord(entry,client.id,()=>showClientHistory(client,page,back))));
    content.querySelector('#history-prev')?.addEventListener('click',()=>showClientHistory(client,page-1,back));
    content.querySelector('#history-next')?.addEventListener('click',()=>showClientHistory(client,history.next,back));
  } catch(error) {
    if(content.isConnected) content.textContent=msg(error);
  }
}

function requestDownload(blob,filename) {
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=url;
  link.download=filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function pdfFilename(resp) {
  const token=resp.headers.get('Content-Disposition')?.split("filename*=UTF-8''")[1];
  return token?decodeURIComponent(token):'Документ.pdf';
}
async function produce(release,control) {
  if(issueBusy || updateAmounts()) return;
  issueBusy=true;
  updateAmounts();
  const form=document.querySelector('#docform');
  const error=document.querySelector('#doc-error');
  displayError(error,'');
  const epoch=pdfEpoch;
  await loading(control,release?'Сохранение…':'Подготовка…',async()=>{
    try {
      const test=draft.testInvoice===true;
      const result=await api(test?'/api/assistant/test-invoice':release?'/api/issue':'/api/preview','POST',{...draft,previewRevision});
      const blob=await result.blob();
      if(release) {
        requestDownload(blob,pdfFilename(result));
        if(test) {showNotice('Тестовый PDF скачан. В историю он не добавлен.');return;}
        showNotice('Документ сохранён в истории.');
        const type=draft.type;
        const refreshed=await api('/api/workspace').catch(()=>null);
        if(refreshed) desk=refreshed;
        if(epoch===pdfEpoch && refreshed) {
          draft=newDraft();
          draft.type=type;
          draft.number=desk.numbers[type];
          dirty=false;
          fieldErrors={};
          previewRevision='';
          if(page==='new') renderEditor();
        }
      } else if(epoch===pdfEpoch && page==='new') {
        previewRevision=result.headers.get('X-PDF-Revision') || '';
        if(previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl=URL.createObjectURL(blob);
        openDialog('Предпросмотр PDF','<iframe title="Предпросмотр документа" src="'+previewUrl+'"></iframe>'+
          '<div class="form-actions"><a class="btn" target="_blank" rel="noopener" href="'+previewUrl+'">Открыть в новой вкладке</a></div>','preview');
      }
    } catch(problem) {
      if(epoch!==pdfEpoch || page!=='new') return;
      fieldErrors=problem.fields || {};
      setFormErrors(form,fieldErrors);
      updateAmounts(problem.rows);
      displayError(error,msg(problem));
      document.querySelector('#view [aria-invalid="true"]')?.focus();
      if(problem.error?.includes('после предпросмотра')) previewRevision='';
    }
  });
  issueBusy=false;
  updateAmounts();
}
function renderOrg() {
  const view=document.querySelector('#view');
  view.innerHTML='<form class="settings" id="org-form">'+(desk.org?.demo?'<p class="note">Здесь вымышленные реквизиты. Замените их перед выпуском рабочих документов.</p>':'')+
    '<div class="settings-grid">'+Object.entries(orgFields).map(([key,label])=>field(key,label,desk.org?.[key],{
      numeric:['inn','bik','account','correspondent'].includes(key),className:['name','address','bank'].includes(key)?'full':'',
      max:{name:120,inn:12,address:210,bank:120,bik:9,account:20,correspondent:20}[key],
    })).join('')+'</div><p class="error" role="status" hidden></p><div>'+button('Сохранить реквизиты',{type:'submit',className:'primary'})+'</div></form>';
  const form=document.querySelector('#org-form');
  clearFieldOnInput(form);
  form.onsubmit=event=>{
    event.preventDefault();
    loading(event.submitter,'Сохранение…',async()=>{
      try {
        desk.org=await api('/api/org','PUT',formData(form));
        if(page==='org') renderOrg();
        showNotice('Реквизиты сохранены.');
      } catch(problem) {
        setFormErrors(form,problem.fields || {});
        displayError(form.querySelector('p.error'),msg(problem));
        form.querySelector('[aria-invalid="true"]')?.focus();
      }
    });
  };
}
async function showClientCard(client,page=0){
  openDialog(escape(client.name),'<div class="client-card-meta"><span class="muted">'+
    [client.code?'Клиент №'+escape(client.code):'',escape(client.address)].filter(Boolean).join(' · ')+
    '</span><div class="form-actions">'+button('Редактировать',{id:'card-edit'})+'</div></div>'+
    '<div id="client-card-content" role="region" aria-label="Данные клиента"><p role="status">Загрузка…</p></div>','client-card-dialog');
  dialog.querySelector('#card-edit').onclick=()=>clientDialog(client);
  const back=()=>showClientCard(client,page);
  const content=dialog.querySelector('#client-card-content');
  try{
    const card=await api('/api/pickups/clients/'+encodeURIComponent(client.id)+'/card?page='+page);
    if(!content.isConnected||!dialog.open)return;
    content.innerHTML=renderClientCard(card,{escape,download:icons.download,page,canManage:desk.canManagePickups});
    bindClientCardEditors(content,card,client,back);
    if(card.waybill)bindLineItems(content,{
      item:{...card.waybill,canSetPrice:desk.canManagePickups},clientCode:client.code,
      api,escape,loading,displayError,msg,trigger:'#card-edit-waybill-items',editorHost:'#card-waybill-items-editor',quickRead:'#card-items-recognize',
      onSave:(saved,addCatalog)=>{showNotice(addCatalog?'Позиции сохранены. Новых товаров в каталоге: '+saved.catalogAdded+'.':'Позиции накладной сохранены.');back();},
    });
    content.querySelector('#card-prev')?.addEventListener('click',()=>showClientCard(client,page-1));
    content.querySelector('#card-next')?.addEventListener('click',()=>showClientCard(client,card.next));
  }catch(error){if(content.isConnected)content.textContent=msg(error);}
}
function bindClientCardEditors(root,card,client,back) {
  const pickup=card.pickup, replacing=!!pickup?.file_name;
  const waybillTrigger=root.querySelector('#card-edit-waybill');
  const waybillSlot=root.querySelector('#card-waybill-editor');
  if(!waybillTrigger||!waybillSlot)return;
  const attachment='<div class="field"><label for="card-waybill-input">Файл накладной</label>'+
    '<input class="input file-input" id="card-waybill-input" type="file" name="attachment" required aria-describedby="card-waybill-help">'+
    '<small class="muted" id="card-waybill-help">До 2,5 МБ.</small></div>';
  function closeEditor(trigger){
    waybillSlot.replaceChildren();
    waybillTrigger.setAttribute('aria-expanded','false');
    trigger?.focus();
  }
  function editor(trigger,slot,fields,label,save){
    if(root.querySelector('form[aria-busy="true"]'))return;
    if(trigger.getAttribute('aria-expanded')==='true'){closeEditor(trigger);return;}
    closeEditor();
    trigger.setAttribute('aria-expanded','true');
    slot.innerHTML='<form class="client-card-editor">'+fields+'<p class="error" role="status" hidden></p>'+
      '<div class="form-actions">'+button('Отмена',{id:'card-editor-cancel'})+button(label,{type:'submit',className:'primary'})+'</div></form>';
    const form=slot.querySelector('form'), cancel=form.querySelector('#card-editor-cancel');
    cancel.onclick=()=>closeEditor(trigger);
    form.onsubmit=event=>{
      event.preventDefault();
      if(form.getAttribute('aria-busy')==='true')return;
      form.setAttribute('aria-busy','true');
      cancel.disabled=true;
      loading(event.submitter,'Сохраняем…',async()=>{
        const error=form.querySelector('p.error');displayError(error,'');
        try {
          const message=await save(form);
          showNotice(message);
          if(root.isConnected&&dialog.open)back();
        } catch(problem) {displayError(error,problem?.error||problem?.message||msg(problem));}
        finally {form.removeAttribute('aria-busy');cancel.disabled=false;}
      });
    };
    form.querySelector('input')?.focus();
  }
  waybillTrigger.onclick=()=>{
    const id=pickup?.id??crypto.randomUUID();
    editor(waybillTrigger,waybillSlot,(replacing?'<p class="muted">Новый файл станет текущей накладной.</p>':'')+
      attachment,replacing?'Заменить накладную':'Сохранить накладную',async form=>{
      const file=await waybillPayload(form.elements.attachment.files[0]);
      if(!pickup)await api('/api/pickups','POST',{id,clientId:client.id,file});
      else await api('/api/pickups/'+encodeURIComponent(id)+'/file'+(replacing?'/replace':''),'POST',{file});
      return replacing?'Накладная заменена.':'Накладная прикреплена.';
    });
  };
}
function renderClients() {
  const view=document.querySelector('#view');
  view.innerHTML='<section class="subpage" aria-label="Список клиентов"><div class="list-toolbar">'+
    field('client-filter','Поиск клиента','',{placeholder:'Имя, фамилия или внутренний номер…'})+button('Добавить клиента',{id:'new-client',className:'primary'})+
    '</div><div class="table-viewport" tabindex="0" role="region" aria-label="Таблица клиентов">'+
    '<table class="list clients-list"><thead><tr><th>Имя и фамилия</th><th>Внутренний номер</th><th>Действие</th></tr></thead><tbody id="client-rows"></tbody></table></div></section>';
  const input=view.querySelector('input');
  const body=view.querySelector('tbody');
  function filter() {
    const query=input.value.trim().toLocaleLowerCase('ru');
    const clients=desk.clients.filter(item=>[item.name,item.code].join(' ').toLocaleLowerCase('ru').includes(query));
    body.innerHTML=clients.length?clients.map(item=>'<tr data-client-card="'+escape(item.id)+'"><td><button class="client-card-link" type="button">'+icons.client+escape(item.name)+'</button>'+(item.demo?' <small class="muted">· Пример</small>':'')+
      '</td><td class="num">'+escape(item.code || '—')+
      '</td><td><div class="client-row-actions"><button type="button" class="btn" data-edit="'+item.id+'">Редактировать</button>'+
      clientRemoveButton(item,true)+'</div></td></tr>').join(''):
      '<tr><td colspan="3" class="empty">'+(query?'Клиент не найден.':'Клиентов пока нет.')+'</td></tr>';
  }
  input.oninput=filter;
  body.onclick=event=>{
    const remove=event.target.closest('[data-remove-client]');
    if(remove) {
      const client=desk.clients.find(item=>item.id===remove.dataset.removeClient);
      if(client) confirmClientDeletion(client,()=>{dialog.close();filter();input.focus();});
      return;
    }
    const control=event.target.closest('button[data-edit]');
    if(control) {clientDialog(desk.clients.find(item=>item.id===control.dataset.edit));return;}
    const row=event.target.closest('[data-client-card]');
    if(row){
      const client=desk.clients.find(item=>item.id===row.dataset.clientCard);
      if(client)void showClientCard(client);
    }
  };
  document.querySelector('#new-client').onclick=()=>clientDialog();
  filter();
}
async function renderHistory() {
  const view=document.querySelector('#view');
  view.innerHTML='<section class="subpage" aria-label="Выпущенные документы"><div class="list-toolbar">'+
    field('history-filter','Поиск документа','',{placeholder:'Номер или клиент…'})+'</div><div class="table-viewport" tabindex="0" role="region" aria-label="Таблица документов">'+
    '<table class="list"><thead><tr><th>Тип</th><th>Номер</th><th>Дата</th><th>Клиент</th><th class="right">Сумма, ₽</th><th>Файл</th></tr></thead>'+
    '<tbody><tr><td colspan="6" class="empty">Загрузка…</td></tr></tbody></table></div><p class="error" role="status" hidden></p></section>';
  const input=view.querySelector('input');
  const body=view.querySelector('tbody');
  function filter() {
    const query=input.value.trim().toLocaleLowerCase('ru');
    const matches=historyRows.filter(item=>(item.number+' '+item.client).toLocaleLowerCase('ru').includes(query));
    body.innerHTML=matches.length?matches.map(item=>'<tr><td>'+(item.type==='act'?'Акт':'Счёт')+'</td><td class="num">'+escape(item.number)+
      '</td><td class="num">'+dateText(item.date)+'</td><td>'+escape(item.client)+'</td><td class="right num">'+money(item.total)+
      '</td><td><a class="btn" href="/api/pdf/'+item.id+'" download>'+icons.download+'Скачать</a></td></tr>').join(''):
      '<tr><td colspan="6" class="empty">'+(query?'По этому запросу ничего не найдено.':'Выпущенных документов пока нет.')+'</td></tr>';
  }
  try {
    historyRows=await api('/api/history');
    input.oninput=filter;
    filter();
  } catch(problem) {
    body.innerHTML='';
    displayError(view.querySelector('p.error'),msg(problem));
  }
}
const resetToken=new URL(location.href).searchParams.get('reset');
if(typeof __GITHUB_PAGES__!=='undefined' && __GITHUB_PAGES__) {
  app.innerHTML='<main id="main" class="auth-shell"><section class="auth" aria-label="Фулфилмент"><div class="brand">'+brand+'</div>'+
    '<h1>Счета и акты</h1><p class="muted">Вход, выпуск документов и общая история станут доступны после подключения сервера.</p></section></main>';
} else {
  try {
    const session=await api('/api/session');
    sessionActive=session.signedIn;
    roleLogin=Boolean(session.roleLogin);
    if(resetToken) {
      history.replaceState(null,'','/'+location.hash);
      if(!roleLogin) renderAuth('reset',resetToken);
      else renderAuth();
    } else if(session.signedIn && !session.first) await openDesk(session.role);
    else renderAuth(session.first?'first':'login');
  } catch(problem) {
    renderAuth();
    displayError(document.querySelector('#auth-error'),msg(problem));
  }
}
