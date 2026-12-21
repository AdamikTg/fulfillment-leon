import {stockFields} from './catalog-stock.js';
const headers=['Наименование','Ед.','По накладной','Принято','Цена за ед., ₽'];
const keys=['name','unit','ordered','received','price'];
const empty=()=>({name:'',unit:'шт.',ordered:'',received:'',price:''});
const number=value=>value==null||value===''?'—':String(value).replace('.',',');
const normalizeCode=value=>String(value??'').trim().replace(/^0+(?=\d)/u,'');
export function pickupLineTable(rows,e){
  if(!rows?.length)return '<p class="muted">Позиции пока не внесены.</p>';
  return '<div class="table-viewport pickup-items-scroll" tabindex="0" role="region" aria-label="Перечень товаров">'+
    '<table class="list pickup-items-table" role="table"><thead role="rowgroup"><tr role="row">'+headers.map((h,i)=>'<th scope="col" role="columnheader"'+(i>=2?' class="right"':'')+'>'+h+'</th>').join('')+
    '</tr></thead><tbody role="rowgroup">'+rows.map(r=>'<tr role="row"><th scope="row" role="rowheader">'+e(r.name)+'</th><td role="cell" class="pickup-line-unit">'+e(r.unit)+'</td>'+
      ['ordered','received','price'].map((k,i)=>'<td role="cell" class="right num"><small class="pickup-line-mobile-label" aria-hidden="true">'+
        ['По накладной','Принято','Цена за ед., ₽'][i]+'</small>'+e(number(r[k]))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
export function itemFileWarning(item){
  return item.file_name&&item.line_items?.length&&item.line_items_waybill_version!==item.waybill_version?
    '<p class="note">Файл накладной изменился. Сверьте сохранённые позиции с новым файлом.</p>':'';
}
export function lineItemsSection(item,e){
  return '<section class="pickup-items-section"><header><h3>Перечень товаров</h3>'+
    ((item.canSetPrice&&!item.file_name)||(!item.canSetPrice&&item.line_items?.length)?'<button type="button" class="btn" id="pickup-items-edit" aria-expanded="false">'+
      (item.canSetPrice?'Изменить позиции':'Внести принятое')+'</button>':'')+
    '</header>'+itemFileWarning(item)+pickupLineTable(item.line_items,e)+'<div id="pickup-items-editor"></div></section>';
}
function rowMarkup(r,i,e,{manager=true,creation=false}={}){
  return '<fieldset class="pickup-item-row"><legend>Позиция '+(i+1)+'</legend>'+
    keys.map((k,j)=>[k,j]).filter(([k])=>!creation||k!=='received').map(([k,j])=>
      '<label class="pickup-item-'+k+'"><span>'+headers[j]+'</span>'+
      '<input class="input" type="text" data-key="'+k+'" data-row="'+i+'" value="'+e(r[k]??'')+'" '+
      (manager||k==='received'?'':'readonly ')+(k==='name'?'maxlength="180"'+(creation?'':' required'):
      k==='unit'?'maxlength="28"'+(creation?'':' required'):'maxlength="24" inputmode="decimal"'+(k==='ordered'&&!creation?' required':''))+'></label>').join('')+
    (manager?'<button class="btn" type="button" data-remove="'+i+'" aria-label="Удалить позицию '+(i+1)+'">Удалить</button>':'')+'</fieldset>';
}
export function creationItemsMarkup(){
  return '<section class="pickup-items-section"><header><h3>Перечень товаров</h3>'+
    '<button class="btn" type="button" id="new-pickup-item">Добавить товар</button></header>'+
    '<p class="muted" id="new-pickup-items-empty">Можно оставить пустым и внести товары позже.</p>'+
    '<div id="new-pickup-items"></div></section>';
}
export function bindCreationItems(form,e){
  const host=form.querySelector('#new-pickup-items'),add=form.querySelector('#new-pickup-item');
  const help=form.querySelector('#new-pickup-items-empty'),rows=[empty()];
  function render(focus){
    host.innerHTML=rows.map((r,i)=>rowMarkup(r,i,e,{creation:true})).join('');
    help.hidden=rows.some(row=>row.name||row.ordered||row.price);
    add.disabled=rows.length>=100;
    if(focus!=null)host.querySelector('[data-row="'+focus+'"]')?.focus();
  }
  add.onclick=()=>{if(rows.length<100){rows.push(empty());render(rows.length-1);}};
  host.oninput=event=>{
    const {row,key}=event.target.dataset;
    if(rows[row]&&keys.includes(key))rows[row][key]=event.target.value;
  };
  host.onclick=event=>{
    const remove=event.target.closest('[data-remove]');
    if(remove){rows.splice(Number(remove.dataset.remove),1);render();add.focus();}
  };
  render();
  return ()=>rows.filter(row=>row.name.trim()||row.ordered.trim()||row.price.trim()||row.unit.trim()!=='шт.').map(row=>({...row}));
}
export function bindLineItems(root,{item,clientCode,api,escape:e,loading,displayError,msg,onSave,trigger='#pickup-items-edit',editorHost='#pickup-items-editor',quickRead='#pickup-items-recognize'}){
  const opener=root.querySelector(trigger),host=root.querySelector(editorHost);
  if(!opener||!host)return;
  const manager=item.canSetPrice;
  let rows,request=0,dirty=false;
  const close=()=>{request++;host.replaceChildren();opener.setAttribute('aria-expanded','false');opener.focus();};
  const open=(focus=true)=>{
    if(host.firstChild){if(focus)host.querySelector('input,button')?.focus();return;}
    rows=(item.line_items??[]).map(r=>({...r}));
    dirty=false;
    const token=++request;
    opener.setAttribute('aria-expanded','true');
    host.innerHTML='<form class="pickup-item-editor">'+
      (manager?'<p class="muted">Сверьте позиции с оригиналом. «Принято» заполняется после фактического пересчёта.</p>'+
      '<div class="pickup-items-tools">'+
      (item.file_name?'<button class="btn" type="button" id="pickup-items-ocr">Прочитать файл ещё раз</button>':'')+
      '<button class="btn" type="button" id="pickup-items-catalog">Из каталога клиента</button>'+
      '<button class="btn" type="button" id="pickup-items-add">Добавить строку</button></div><div id="pickup-items-catalog-list"></div>':
      '<p class="muted">Укажите принятое количество по каждой позиции. Остальные поля меняет руководство.</p>')+
      '<p class="muted" role="status" id="pickup-items-message"></p><div id="pickup-item-rows"></div>'+
      (manager&&clientCode?'<label class="pickup-catalog-add"><input type="checkbox" name="addCatalog"><span>Добавить недостающие товары в каталог клиента <small>Остатки не изменятся</small></span></label>':'')+
      '<p class="error" role="status" hidden></p>'+
      '<div class="form-actions"><button class="btn" type="button" id="pickup-items-cancel">Отмена</button>'+
      '<button class="btn primary" type="submit">Сохранить позиции</button></div></form>';
    const form=host.querySelector('form'),target=form.querySelector('#pickup-item-rows');
    const status=form.querySelector('#pickup-items-message'),error=form.querySelector('.error');
    const busy=()=>form.hasAttribute('aria-busy');
    function renderRows(focus){
      target.innerHTML=rows.length?rows.map((r,i)=>rowMarkup(r,i,e,{manager})).join(''):
        '<p class="muted">Добавьте первую позицию вручную, из каталога или из накладной.</p>';
      if(focus!=null)target.querySelector('[data-row="'+focus+'"]')?.focus();
    }
    function append(items,{ocr=false}={}){
      const size=rows.length;
      const seen=new Set(rows.filter(r=>r.name).map(r=>r.name.trim().toLocaleLowerCase('ru')));
      const key=r=>[r.name.trim().toLocaleLowerCase('ru'),r.ordered,r.unit?.toLocaleLowerCase('ru'),r.price||''].join('\u0000');
      const old=new Map();
      if(ocr)for(const row of rows)old.set(key(row),(old.get(key(row))??0)+1);
      for(const row of items){
        if(ocr&&old.get(key(row))>0){old.set(key(row),old.get(key(row))-1);continue;}
        const name=row.name.trim().toLocaleLowerCase('ru');
        if(rows.length>=100)break;
        if(!ocr&&name&&seen.has(name))continue;
        if(name)seen.add(name);
        rows.push({...empty(),...row});
      }
      if(rows.length!==size){dirty=true;renderRows(size);}
      return rows.length-size;
    }
    target.oninput=event=>{
      const {row,key}=event.target.dataset;
      if(rows[row]&&keys.includes(key)){rows[row][key]=event.target.value;dirty=true;}
    };
    target.onclick=event=>{
      const remove=event.target.closest('[data-remove]');
      if(remove&&!busy()){rows.splice(Number(remove.dataset.remove),1);dirty=true;renderRows();}
    };
    form.querySelector('#pickup-items-add')?.addEventListener('click',()=>{if(!busy())append([empty()]);});
    form.querySelector('#pickup-items-cancel').onclick=()=>{if(!busy())close();};
    let inspected=false;
    const ocr=form.querySelector('#pickup-items-ocr');
    if(ocr)ocr.onclick=()=>{
      if(busy()||inspected)return;
      form.setAttribute('aria-busy','true');
      ocr.disabled=true;displayError(error,'');status.textContent='Распознаём файл…';
      void (async()=>{
        try{
          const reply=await fetch('/api/pickups/'+encodeURIComponent(item.id)+'/file',{credentials:'same-origin'});
          if(!reply.ok)throw Error('Не удалось получить накладную. Проверьте вложение.');
          const {inspectWaybill}=await import('./waybill-ocr.js');
          const result=await inspectWaybill(await reply.blob());
          if(!form.isConnected||request!==token)return;
          const added=append(result.rows,{ocr:true});
          if(added)inspected=true;
          status.textContent=added?'Добавлено для проверки: '+added+'. Сверьте строки, затем сохраните.':
            result.rows.length?'Новых строк нет: названия уже есть в перечне.':'Не удалось уверенно выделить строки. Заполните их вручную или из каталога.';
          if(result.truncated)status.textContent+=' Обработаны только первые 3 страницы или первые 100 строк.';
        }catch(problem){if(form.isConnected){status.textContent='';displayError(error,problem.message||msg(problem));}}
        finally{form.removeAttribute('aria-busy');ocr.disabled=inspected;}
      })();
    };
    const catalog=form.querySelector('#pickup-items-catalog');
    if(catalog)catalog.onclick=async()=>{
      if(busy())return;
      const box=form.querySelector('#pickup-items-catalog-list');
      if(box.firstChild){box.replaceChildren();return;}
      if(!clientCode){status.textContent='У клиента нет внутреннего номера для поиска в каталоге. Введите позиции вручную.';return;}
      catalog.disabled=true;status.textContent='Загружаем каталог клиента…';
      try{
        const {products}=await api('/api/catalog');
        if(!form.isConnected||request!==token)return;
        const own=products.filter(p=>normalizeCode(stockFields(p).client)===normalizeCode(clientCode));
        status.textContent=own.length?'':'В каталоге этого клиента нет товаров.';
        if(!own.length)return;
        box.innerHTML='<label class="field"><span>Найти товар клиента</span><input type="search" class="input"></label><div class="pickup-items-options"></div>';
        const input=box.querySelector('input'),options=box.querySelector('.pickup-items-options');
        input.oninput=()=>{
          const query=input.value.trim().toLocaleLowerCase('ru');
          const entries=own.map((p,i)=>({p,i})).filter(({p})=>[p.name,p.sku].join(' ').toLocaleLowerCase('ru').includes(query)).slice(0,20);
          options.innerHTML=entries.length?entries.map(({p,i})=>'<button class="btn" type="button" data-catalog-row="'+i+'">'+e(p.name)+(p.sku?' · '+e(p.sku):'')+'</button>').join(''):'<p class="muted">Ничего не найдено.</p>';
        };
        options.onclick=event=>{
          const button=event.target.closest('[data-catalog-row]');
          if(!button||busy())return;
          const p=own[Number(button.dataset.catalogRow)];
          const added=append([{name:p.name,unit:p.unit||'шт.'}]);
          status.textContent=added?'Товар добавлен. Укажите количество.':'Такое наименование уже в перечне.';
        };
        input.oninput();input.focus();
      }catch(problem){if(form.isConnected)displayError(error,msg(problem));}
      finally{catalog.disabled=false;}
    };
    form.onsubmit=event=>{
      event.preventDefault();
      if(busy())return;
      const addCatalog=form.elements.addCatalog?.checked===true;
      if(!dirty&&!addCatalog&&!(manager&&itemFileWarning(item))){close();return;}
      const submit=event.submitter;
      form.setAttribute('aria-busy','true');displayError(error,'');
      return loading(submit,'Сохраняем…',async()=>{
        try{
          const saved=await api('/api/pickups/'+encodeURIComponent(item.id)+'/items','PUT',{
            revision:item.line_items_revision,waybillVersion:item.waybill_version,rows,addCatalog,
          });
          if(form.isConnected)onSave(saved,addCatalog);
        }catch(problem){displayError(error,msg(problem));}
        finally{form.removeAttribute('aria-busy');}
      });
    };
    renderRows();
    if(focus)form.querySelector('input:not([readonly]),button')?.focus();
  };
  opener.onclick=()=>open();
  const quick=root.querySelector(quickRead);
  if(quick)quick.onclick=()=>{
    open(false);
    host.querySelector('#pickup-items-ocr')?.click();
    host.querySelector('#pickup-items-message')?.scrollIntoView({block:'nearest'});
  };
}
