import { recentAssistantTurns } from '../src/assistant-history.js';
import { stockFields } from './catalog-stock.js';
import { normalizeProductName,stockAvailabilityRank } from '../src/catalog.js';

const aiIcon='<svg class="assistant-icon" aria-hidden="true" focusable="false" width="25" height="24" viewBox="0 0 25 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path stroke-width="1.55" d="M5.2 2.8h14.6a3.7 3.7 0 0 1 3.7 3.7v8a3.7 3.7 0 0 1-3.7 3.7h-9.2L5.5 22v-3.8h-.3a3.7 3.7 0 0 1-3.7-3.7v-8a3.7 3.7 0 0 1 3.7-3.7Z"/><path stroke-width="1.45" d="m7.4 13.9 2.8-6.5 2.8 6.5m-4.6-2.2h3.6m4.3-4.3v6.5"/></svg>';
const closeIcon='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="m5 5 8 8m0-8-8 8"/></svg>';
const searchIcon='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"><circle cx="7.5" cy="7.5" r="4.3"/><path d="m10.6 10.6 3.7 3.7"/></svg>';
const sendIcon='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14V4M4.6 8.4 9 4l4.4 4.4"/></svg>';
const arrow='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9h11m-4-4 4 4-4 4"/></svg>';

export const assistantLauncher=()=>'<button class="btn assistant-launch" id="assistant-launch" type="button" aria-label="ИИ-ассистент" aria-haspopup="dialog" aria-controls="assistant-panel" aria-expanded="false">'+aiIcon+'<span>ИИ-ассистент</span></button>';

export const assistantPanel=()=>'<dialog id="assistant-panel" class="assistant-panel" aria-labelledby="assistant-title"><div class="assistant-shell">'+
  '<header class="assistant-head">'+aiIcon+'<div><h2 id="assistant-title">ИИ-ассистент</h2><p class="muted">SellersGroupAi</p></div>'+
  '<button class="btn flat assistant-close" type="button" aria-label="Закрыть ассистента" autofocus>'+closeIcon+'</button></header>'+
  '<div class="assistant-body"><p>Спросите про товары, клиентов, остатки, заборы или документы.</p>'+
  '<div class="assistant-options"><button class="btn assistant-option" type="button" data-assistant-find>'+searchIcon+'Найти остаток товара'+arrow+'</button>'+
  '<a class="btn assistant-option" href="#pickup">Открыть заборы'+arrow+'</a><a class="btn assistant-option" href="#history">Открыть историю документов'+arrow+'</a></div>'+
  '<div class="assistant-conversation" role="log" aria-label="Ответы ассистента"></div>'+
  '<p id="assistant-status" class="assistant-status" role="status" aria-live="polite"></p><ul class="assistant-results" aria-label="Найденные товары" hidden></ul></div>'+
  '<form id="assistant-chat" class="assistant-form"><label for="assistant-question">Ваш вопрос</label><div class="assistant-input-row">'+
  '<input id="assistant-question" class="input" placeholder="Например: как скачать счёт?" maxlength="300" autocomplete="off" required>'+
  '<button class="btn primary" type="submit" aria-label="Отправить вопрос">'+sendIcon+'</button></div>'+
  '</form>'+
  '<form id="assistant-catalog" class="assistant-form" role="search" hidden><label for="assistant-query">Поиск по каталогу</label><div class="assistant-input-row">'+
  '<input id="assistant-query" class="input" placeholder="Название, артикул или № клиента" maxlength="160" autocomplete="off" required>'+
  '<button class="btn primary" type="submit" aria-label="Искать">'+searchIcon+'</button></div>'+
  '<button type="button" class="btn flat assistant-back">Вернуться к вопросу</button></form></div></dialog>';

// A single in-memory conversation for this document. Never persist it in local
// storage or cookies, and drop it when the authenticated workspace is left.
let turns=[];
let chatContext={};
let pendingTurn=null;
let renderCurrent=null;
export function resetAssistantHistory() {
  turns=[];
  chatContext={};
  pendingTurn=null;
  renderCurrent=null;
}

const fold=value=>normalizeProductName(value??'').toLocaleLowerCase('ru').replaceAll('ё','е');
const clientCode=value=>value.replace(/^0+(?=[0-9])/,'');
export function bindAssistant(root,api,escape,receiveInvoice,activeClient) {
  const panel=root.querySelector('#assistant-panel');
  const launch=root.querySelector('#assistant-launch');
  const status=panel.querySelector('#assistant-status');
  const results=panel.querySelector('.assistant-results');
  const form=panel.querySelector('#assistant-catalog');
  const chat=panel.querySelector('#assistant-chat');
  const question=chat.querySelector('input');
  const conversation=panel.querySelector('.assistant-conversation');
  const query=form.querySelector('input');
  let generation=0;
  function showCatalog(mode,focus=true) {
    form.hidden=!mode; chat.hidden=mode;
    if(!mode) {results.hidden=true;status.textContent='';}
    if(focus) (mode?query:question).focus();
  }
  launch.onclick=()=>{
    panel.showModal();
    launch.setAttribute('aria-expanded','true');
    renderChat(true);
  };
  panel.querySelector('.assistant-close').onclick=()=>panel.close();
  panel.querySelector('[data-assistant-find]').onclick=()=>showCatalog(true);
  panel.querySelector('.assistant-back').onclick=()=>showCatalog(false);
  panel.addEventListener('close',()=>{
    generation++;
    showCatalog(false,false);
    launch.setAttribute('aria-expanded','false');
    form.reset();
    form.querySelector('button').disabled=false;
    results.replaceChildren();
    results.hidden=true;
    status.textContent='';
    if(launch.isConnected) launch.focus();
  });
  panel.addEventListener('click',event=>{
    if(event.target===panel || event.target.closest('a')) panel.close();
  });
  const appendText=(host,tag,text)=>{
    const node=document.createElement(tag);node.textContent=text;host.append(node);return node;
  };
  const send=chat.querySelector('button[type="submit"]');
  function revealMessage(host,text,animate) {
    if(!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      appendText(host,'p',text);
      return;
    }
    const p=document.createElement('p');
    const full=appendText(p,'span',text);full.className='assistant-sr-only';full.style.userSelect='none';
    const visual=appendText(p,'span','');visual.setAttribute('aria-hidden','true');
    host.append(p);
    const glyphs=Array.from(text);
    const duration=Math.min(600,Math.max(160,glyphs.length*7));
    const start=performance.now();
    function frame(now) {
      if(!visual.isConnected) return;
      const done=Math.min(1,(now-start)/duration);
      visual.textContent=done===1?text:glyphs.slice(0,Math.max(1,Math.ceil(done*glyphs.length))).join('');
      if(done<1 && panel.open) requestAnimationFrame(frame);
      else {
        visual.remove();
        full.classList.remove('assistant-sr-only');
        full.style.removeProperty('user-select');
      }
    }
    requestAnimationFrame(frame);
  }
  function showTyping(host) {
    appendText(host,'span','Готовлю ответ…').className='assistant-sr-only';
    const dots=document.createElement('span');
    dots.className='assistant-typing';dots.setAttribute('aria-hidden','true');
    for(let i=0;i<3;i++) dots.append(document.createElement('i'));
    host.append(dots);
  }
  function renderChat(scroll=false) {
    if(!panel.isConnected) return;
    send.disabled=Boolean(pendingTurn);
    conversation.replaceChildren();
    for(const turn of turns){
      const entry=document.createElement('section');
      entry.className='assistant-turn';
      appendText(entry,'p',turn.question).className='assistant-question';
      const response=appendText(entry,'div',turn.error||'');
      response.className='assistant-answer';
      const result=turn.result;
      if(!result&&!turn.error) showTyping(response);
      if(result){
        const animate=Boolean(turn.reveal&&scroll&&panel.open&&turn===turns.at(-1));
        turn.reveal=false;
        if(result.message) revealMessage(response,result.message,animate);
        if(result.kind==='stock-by-client'){
          if(result.clients?.length){
            const list=document.createElement('ul');
            list.className='assistant-client-list';
            list.setAttribute('aria-label','Клиенты по остаткам каталога');
            for(const row of result.clients){
              const card=document.createElement('li');
              appendText(card,'strong',row.name?'№'+row.number+' · '+row.name:'Клиент №'+row.number);
              appendText(card,'span',row.quantity===0?'0 шт.':row.quantity.toLocaleString('ru-RU')+' шт. · позиций: '+row.positions);
              list.append(card);
            }
            response.append(list);
          }
          if(result.notes) appendText(response,'p',result.notes).className='muted';
          const link=appendText(response,'a','Открыть каталог товаров');link.href='#catalog';
        }
        if(result.kind==='client-numbers'&&result.numbers?.length){
          const list=document.createElement('ul');
          list.className='assistant-number-list';
          list.setAttribute('aria-label','Внутренние номера клиентов');
          for(const number of result.numbers) appendText(list,'li',number);
          response.append(list);
        }
        const addFact=(host,row)=>{

          const card=document.createElement('div');card.className='assistant-fact';
          if(result.kind==='stock'||result.kind==='client-overview') {
            appendText(card,'strong',row.name);
            appendText(card,'p',(row.client?'Клиент №'+row.client+' · ':'')+'Остаток: '+(row.stock===null?'не указан':row.stock+' шт.'));
          } else {
            appendText(card,'strong','Заявка №'+row.number+': '+row.stage);
            if(row.collected!==null) appendText(card,'p','Количество при заборе: '+row.collected+(row.unit?' '+row.unit:''));
          }
          host.append(card);
        };
        if(result.kind==='client-overview'&&result.pickups){
          appendText(response,'strong','Заборы');
          if(result.pickupNote) appendText(response,'p',result.pickupNote);
          else if(!result.pickups.length) appendText(response,'p','Заявок на забор нет.');
          else for(const row of result.pickups){
            const card=document.createElement('div');card.className='assistant-fact';
            appendText(card,'strong','№'+row.number+' · '+row.stage);
            if(row.date) appendText(card,'p',row.date);
            if(row.collected!==null) appendText(card,'p','Количество при заборе: '+row.collected+(row.unit?' '+row.unit:''));
            response.append(card);
          }
        }
        if(result.kind==='client-overview'&&result.rows){
          appendText(response,'strong','Товары в каталоге: '+result.total);
          if(!result.rows.length)appendText(response,'p','Товаров в каталоге не найдено.');
        }
        for(const row of result.rows??[]) addFact(response,row);
        if(result.remaining?.length){
          const details=document.createElement('details');
          details.className='assistant-full-list';
          const count=(result.rows?.length??0)+result.remaining.length;
          const trigger=document.createElement('summary');
          trigger.insertAdjacentHTML('beforeend','<svg class="assistant-full-list-chevron" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>');
          const listLabel=appendText(trigger,'span','Открыть полный список ('+count+')');
          details.append(trigger);
          const overflow=document.createElement('div');
          overflow.className='assistant-full-rows';
          details.append(overflow);
          function syncList(){
            if(details.open&&!overflow.hasChildNodes()) for(const row of result.remaining) addFact(overflow,row);
            listLabel.textContent=details.open?'Свернуть список':'Открыть полный список ('+count+')';
            turn.fullListOpen=details.open;
          }
          if(turn.fullListOpen){details.open=true;syncList();}
          details.addEventListener('toggle',syncList);
          response.append(details);
        }
        if(result.invoiceOffer&&receiveInvoice){
          const actions=document.createElement('div');actions.className='assistant-replies';
          if(!result.offerApplied){
            const action=appendText(actions,'button','Добавить в счёт');
            action.type='button';action.className='btn';
            action.onclick=()=>{
              const issue=receiveInvoice(result.invoiceOffer,panel);
              if(typeof issue==='string'){result.offerNote=issue;renderCurrent?.(true);}
              if(issue===true){result.offerApplied=true;result.offerNote='';renderCurrent?.(false);}
            };
          } else appendText(actions,'span','Добавлено в счёт').className='muted';
          if(result.offerNote)appendText(actions,'p',result.offerNote);
          response.append(actions);
        }
        if(turn===turns.at(-1)&&!result.applied&&['invoice-form','invoice-items'].includes(result.kind)&&result.invoice&&receiveInvoice){
          const action=appendText(response,'button',result.kind==='invoice-items'?'Добавить позиции в счёт':'Открыть заполненный счёт');
          action.type='button';action.className='btn';
          action.onclick=()=>{
            const issue=receiveInvoice(result.invoice,panel);
            if(typeof issue==='string'){result.message=issue;renderCurrent?.(true);}
            if(issue===true){result.applied=true;renderCurrent?.(false);}
          };
        }
        const choices=result.choices??[];
        if(turn===turns.at(-1)&&choices.length){
          const actions=document.createElement('div');actions.className='assistant-replies';
          for(const label of choices){
            const chip=appendText(actions,'button',label);
            chip.type='button';chip.className='btn';
            chip.onclick=()=>{if(!pendingTurn){question.value=label;chat.requestSubmit();}};
          }
          response.append(actions);
        }
        for(const [index,article] of (result.articles??[]).entries()) {
          if(!result.paraphrased) revealMessage(response,article.text,animate&&!result.message&&index===0);
          const link=appendText(response,'a',article.title);
          if(['#new','#pickup','#catalog','#clients','#history','#org'].includes(article.href)) link.href=article.href;
        }
      }
      conversation.append(entry);
    }
    if(scroll&&panel.open) conversation.lastElementChild?.scrollIntoView({block:'end'});
  }
  renderCurrent=renderChat;
  renderChat();
  chat.onsubmit=async event=>{
    event.preventDefault();
    if(pendingTurn) return;
    const text=question.value.trim();
    if(!text) {question.focus();return;}
    const history=recentAssistantTurns(turns);
    const turn={question:text};
    pendingTurn=turn;
    turns.push(turn);
    question.value='';
    renderCurrent?.(true);
    try {
      const result=await api('/api/assistant/ask','POST',{question:text,context:chatContext,history,activeClient:activeClient?.()});
      if(pendingTurn!==turn) return;
      turn.result=result;
      turn.reveal=true;
      if(result.context) chatContext=result.context;
      if(['invoice-form','invoice-items'].includes(result.kind)&&result.invoice&&panel.open&&panel.isConnected&&receiveInvoice){
        const issue=receiveInvoice(result.invoice,panel);
        if(typeof issue==='string')result.message=issue;
        if(issue===true)result.applied=true;
      }
    } catch (problem) {
      if(pendingTurn===turn){
        turn.error=problem?.error||'Не удалось получить ответ. Попробуйте ещё раз.';
        if(panel.isConnected&&panel.open&&!question.value) question.value=text;
      }
    } finally {
      if(pendingTurn===turn){
        pendingTurn=null;
        renderCurrent?.(true);
      }
    }
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const raw=query.value.trim(), key=fold(raw);
    if(!key) {status.textContent='Введите название, артикул или номер клиента.';return;}
    const run=++generation;
    const submit=form.querySelector('button');
    submit.disabled=true;
    results.replaceChildren();
    results.hidden=true;
    status.textContent='Ищу в каталоге…';
    try {
      const match=raw.match(/^(?:[№#]\s*)?([0-9]+)$/u);
      const {products}=await api('/api/catalog');
      if(!panel.isConnected || run!==generation || !panel.open) return;
      const found=products.filter(item=>{
        const {client}=stockFields(item);
        return (client && match && clientCode(client)===clientCode(match[1])) || fold(item.name).includes(key) || fold(item.sku).includes(key);
      });
      found.sort((a,b)=>stockAvailabilityRank(stockFields(a).stock)-stockAvailabilityRank(stockFields(b).stock));
      if(!found.length) {status.textContent='В каталоге ничего не найдено.';return;}
      status.textContent=found.length>12?'Показаны первые 12 из '+found.length+'. Уточните запрос.':'Найдено: '+found.length;
      results.innerHTML=found.slice(0,12).map(item=>{
        const {client,stock}=stockFields(item);
        return '<li><strong>'+escape(item.name)+'</strong><span>№ клиента: '+escape(client||'—')+
          '</span><span>Остаток: '+(stock===''?'не указан':escape(stock)+' шт.')+'</span></li>';
      }).join('');
      results.hidden=false;
    } catch {
      if(run===generation && panel.open && panel.isConnected) status.textContent='Не удалось открыть каталог. Попробуйте ещё раз.';
    } finally {if(run===generation) submit.disabled=false;}
  };
}
