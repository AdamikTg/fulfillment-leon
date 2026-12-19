import { stockFields } from './catalog-stock.js';
import { normalizeProductName } from '../src/catalog.js';

const aiIcon='<svg class="assistant-icon" aria-hidden="true" focusable="false" width="25" height="24" viewBox="0 0 25 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path stroke-width="1.55" d="M5.2 2.8h14.6a3.7 3.7 0 0 1 3.7 3.7v8a3.7 3.7 0 0 1-3.7 3.7h-9.2L5.5 22v-3.8h-.3a3.7 3.7 0 0 1-3.7-3.7v-8a3.7 3.7 0 0 1 3.7-3.7Z"/><path stroke-width="1.45" d="m7.4 13.9 2.8-6.5 2.8 6.5m-4.6-2.2h3.6m4.3-4.3v6.5"/></svg>';
const closeIcon='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="m5 5 8 8m0-8-8 8"/></svg>';
const searchIcon='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"><circle cx="7.5" cy="7.5" r="4.3"/><path d="m10.6 10.6 3.7 3.7"/></svg>';
const arrow='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9h11m-4-4 4 4-4 4"/></svg>';

export const assistantLauncher=()=>'<button class="btn assistant-launch" id="assistant-launch" type="button" aria-label="ИИ-ассистент" aria-haspopup="dialog" aria-controls="assistant-panel" aria-expanded="false">'+aiIcon+'<span>ИИ-ассистент</span></button>';

export const assistantPanel=()=>'<dialog id="assistant-panel" class="assistant-panel" aria-labelledby="assistant-title"><div class="assistant-shell">'+
  '<header class="assistant-head">'+aiIcon+'<div><h2 id="assistant-title">ИИ-ассистент</h2><p class="muted">Фулфилмент</p></div>'+
  '<button class="btn flat assistant-close" type="button" aria-label="Закрыть ассистента" autofocus>'+closeIcon+'</button></header>'+
  '<div class="assistant-body"><p>Здесь можно быстро найти остаток или перейти к работе с документами.</p>'+
  '<div class="assistant-options"><button class="btn assistant-option" type="button" data-assistant-find>'+searchIcon+'Найти остаток товара'+arrow+'</button>'+
  '<a class="btn assistant-option" href="#pickup">Открыть заборы'+arrow+'</a><a class="btn assistant-option" href="#history">Открыть историю документов'+arrow+'</a></div>'+
  '<p id="assistant-status" class="assistant-status" role="status" aria-live="polite"></p><ul class="assistant-results" aria-label="Найденные товары" hidden></ul></div>'+
  '<form class="assistant-form" role="search"><label for="assistant-query">Поиск по каталогу</label><div class="assistant-input-row">'+
  '<input id="assistant-query" class="input" placeholder="Название, артикул или № клиента" maxlength="160" autocomplete="off" required>'+
  '<button class="btn primary" type="submit" aria-label="Искать">'+searchIcon+'</button></div>'+
  '<p class="muted">Пока доступен поиск по каталогу. ИИ-чат и разбор фото не включены.</p></form></div></dialog>';

const fold=value=>normalizeProductName(value??'').toLocaleLowerCase('ru').replaceAll('ё','е');
const clientCode=value=>value.replace(/^0+(?=[0-9])/,'');
export function bindAssistant(root,api,escape) {
  const panel=root.querySelector('#assistant-panel');
  const launch=root.querySelector('#assistant-launch');
  const status=panel.querySelector('#assistant-status');
  const results=panel.querySelector('.assistant-results');
  const form=panel.querySelector('form');
  const query=form.querySelector('input');
  let generation=0;
  launch.onclick=()=>{
    panel.showModal();
    launch.setAttribute('aria-expanded','true');
  };
  panel.querySelector('.assistant-close').onclick=()=>panel.close();
  panel.querySelector('[data-assistant-find]').onclick=()=>query.focus();
  panel.addEventListener('close',()=>{
    generation++;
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
