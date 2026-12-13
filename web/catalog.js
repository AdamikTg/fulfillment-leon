import { CATALOG_BYTE_LIMIT, CATALOG_LIMIT, productErrors } from '../src/catalog.js';
import { clean } from '../src/shared.js';

const importLabel='Загрузить Excel / Google Таблицы';
const roles={name:'Название',sku:'Артикул',unit:'Ед. изм.',extra:'Доп. поле',skip:'Пропустить'};
const aliases={
  name:['наименование','наименование товара','наименование продукции','название','название товара','товар','товары','норменклатура','номенклатура','name','product','product name'],
  sku:['артикул','артикул товара','артикул продавца','sku','код товара','код','article'],
  unit:['ед','ед изм','единица','единица измерения','единицы измерения','unit'],
};
const normalize=value=>clean(value).toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^a-zа-я0-9]+/g,' ').trim();
const matches=(item,query)=>(item.name+' '+item.sku).toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru'));

export function createCatalog({api,dialog,openDialog,escape,field,button,displayError,msg,showNotice}) {
  async function render(host) {
    host.innerHTML='<section class="subpage" aria-label="Общий каталог"><div class="list-toolbar">'+
      field('catalog-search','Поиск товара','',{placeholder:'Название или артикул…'})+button(importLabel,{id:'upload-catalog',className:'primary'})+
      '</div><div class="table-viewport" tabindex="0" role="region" aria-label="Таблица каталога"><table class="list"><thead><tr>'+
      '<th>Название</th><th>Артикул</th><th>Ед. изм.</th><th>Дополнительные поля</th></tr></thead>'+
      '<tbody><tr><td class="empty" colspan="4">Загрузка…</td></tr></tbody></table></div><p class="error" role="status" hidden></p></section>';
    const search=host.querySelector('#catalog-search');
    const listing=host.querySelector('tbody');
    const upload=host.querySelector('#upload-catalog');
    upload.disabled=true;
    try {
      const current=await api('/api/catalog');
      if(!host.isConnected) return;
      function update() {
        const products=current.products.filter(item=>matches(item,search.value));
        listing.innerHTML=products.length ? products.map(item=>'<tr><td>'+escape(item.name)+'</td><td>'+escape(item.sku || '—')+
          '</td><td>'+escape(item.unit || '—')+'</td><td>'+escape(item.extra.map(([key,value])=>key+': '+value).join(' · ') || '—')+'</td></tr>').join('') :
          '<tr><td class="empty" colspan="4">'+(current.products.length?'Товары не найдены.':'Каталог пуст. Загрузите Excel с товарами.')+'</td></tr>';
      }
      search.oninput=update;
      upload.onclick=()=>openImport(current,host);
      upload.disabled=false;
      update();
    } catch(error) {
      listing.innerHTML='';
      displayError(host.querySelector('p.error'),msg(error));
    }
  }

  function openImport(current,host) {
    openDialog(importLabel,'<form id="catalog-import"><p class="muted">До '+CATALOG_LIMIT+
      ' товаров. Укажите столбец с названием. Артикул и единица измерения необязательны. Ненужные столбцы можно пропустить.</p>'+
      '<div class="field"><label for="catalog-file">Файл Excel</label>'+
      '<input class="input file-input" id="catalog-file" type="file" accept=".xlsx,.xls"></div>'+
      '<div class="field" id="catalog-sheet-field" hidden><label for="catalog-sheet">Лист</label><select class="input" id="catalog-sheet"></select></div>'+
      '<label class="catalog-check" id="catalog-header-field" hidden><input type="checkbox" id="catalog-headers" checked>Первая строка — заголовки</label>'+
      '<div id="catalog-mapping" class="catalog-mapping" hidden></div><p id="catalog-import-status" class="muted" role="status" hidden></p>'+
      '<div id="catalog-import-preview" class="table-viewport" tabindex="0" role="region" aria-label="Предпросмотр товаров" hidden></div>'+
      '<div id="catalog-import-issues" class="catalog-issues" hidden></div><p id="catalog-import-error" class="error" role="status" hidden></p>'+
      (current.version?'<label class="catalog-check"><input id="catalog-confirm" type="checkbox">Подтверждаю замену текущего каталога ('+current.products.length+' товаров)</label>':'')+
      '<div class="form-actions"><button type="submit" class="btn primary" disabled>Сохранить каталог</button></div></form>');
    const form=dialog.querySelector('#catalog-import');
    const file=form.querySelector('#catalog-file');
    const sheet=form.querySelector('#catalog-sheet');
    const headers=form.querySelector('#catalog-headers');
    const mapping=form.querySelector('#catalog-mapping');
    const status=form.querySelector('#catalog-import-status');
    const preview=form.querySelector('#catalog-import-preview');
    const issues=form.querySelector('#catalog-import-issues');
    const error=form.querySelector('#catalog-import-error');
    const confirm=form.querySelector('#catalog-confirm');
    const submit=form.querySelector('button[type=submit]');
    let workbook, source=[], headings=[], products=[], valid=false, saving=false;
    const sync=()=>{submit.disabled=saving || !valid || Boolean(confirm && !confirm.checked);};
    confirm?.addEventListener('change',sync);

    function showPreview() {
      const selected=Array.from(mapping.querySelectorAll('select'),select=>select.value);
      products=[];
      valid=false;
      if(confirm) confirm.checked=false;
      displayError(error,'');
      preview.hidden=true;
      issues.hidden=true;
      if(!selected.includes('name') || ['name','sku','unit'].some(role=>selected.filter(value=>value===role).length>1)) {
        displayError(status,'');
        displayError(error,'Укажите один столбец для названия. Артикул и единицу можно выбрать по одному разу.');
        sync();
        return;
      }
      const invalid=[];
      for(const row of source) {
        const product={name:'',sku:'',unit:'',extra:[]};
        selected.forEach((role,index)=>{
          const value=clean(row.values[index]);
          if(role==='extra' && value) product.extra.push([headings[index],value]);
          else if(role!=='skip' && role!=='extra') product[role]=value;
        });
        if(!product.name && !product.sku && !product.unit && !product.extra.length) continue;
        const problems=productErrors(product);
        if(problems.length) invalid.push('Строка '+row.number+': '+problems.join(', ')+'.');
        else products.push(product);
      }
      displayError(status,'Готово к загрузке: '+products.length+'. Строк с ошибками: '+invalid.length+'.');
      if(products.length) {
        preview.innerHTML='<table class="list catalog-preview-table"><caption>Первые '+Math.min(products.length,5)+' из '+products.length+'</caption>'+
          '<thead><tr><th>Название</th><th>Артикул</th><th>Ед.</th><th>Поля</th></tr></thead>'+
          '<tbody>'+products.slice(0,5).map(item=>'<tr><td>'+escape(item.name)+'</td><td>'+escape(item.sku || '—')+'</td><td>'+
          escape(item.unit || '—')+'</td><td>'+item.extra.length+'</td></tr>').join('')+'</tbody></table>';
        preview.hidden=false;
      }
      if(invalid.length) {
        issues.innerHTML='<ul class="error">'+invalid.map(line=>'<li>'+escape(line)+'</li>').join('')+'</ul>';
        issues.hidden=false;
      }
      const exceedsSize=new TextEncoder().encode(JSON.stringify({version:current.version,products})).length>CATALOG_BYTE_LIMIT;
      if(products.length>CATALOG_LIMIT) displayError(error,'Максимум '+CATALOG_LIMIT+' товаров.');
      else if(exceedsSize) displayError(error,'В каталоге слишком много дополнительных данных. Пропустите лишние столбцы.');
      valid=invalid.length===0 && products.length>0 && products.length<=CATALOG_LIMIT && !exceedsSize;
      sync();
    }
    function mapSheet() {
      mapping.hidden=true;
      preview.hidden=true;
      issues.hidden=true;
      valid=false;
      sync();
      try {
        const {data,start}=workbook.grid(sheet.value,{formatted:true,offset:true});
        const populated=data.map((values,index)=>({values,number:start+index})).filter(row=>row.values.some(value=>clean(value)));
        if(!populated.length) throw Error('На листе нет товаров.');
        const width=Math.max(...populated.map(row=>row.values.length));
        headings=Array.from({length:width},(_,index)=>
          (headers.checked?clean(populated[0].values[index]):'') || 'Столбец '+(index+1));
        source=headers.checked?populated.slice(1):populated;
        const recognized=new Set();
        mapping.innerHTML=headings.map((label,index)=>{
          const suggestion=Object.keys(aliases).find(key=>!recognized.has(key) && aliases[key].includes(normalize(label))) || 'extra';
          recognized.add(suggestion);
          const sample=source.find(row=>clean(row.values[index]))?.values[index];
          return '<div class="catalog-map-row"><label for="catalog-col-'+index+'">'+escape(label)+(sample!==undefined?'<small>'+escape(sample)+'</small>':'')+
            '</label><select class="input" id="catalog-col-'+index+'">'+Object.entries(roles).map(([key,title])=>
            '<option value="'+key+'"'+(key===suggestion?' selected':'')+'>'+title+'</option>').join('')+'</select></div>';
        }).join('');
        mapping.hidden=false;
        showPreview();
      } catch(problem) {
        displayError(status,'');
        displayError(error,problem.message || 'Не удалось прочитать лист.');
      }
    }
    mapping.onchange=showPreview;
    sheet.onchange=headers.onchange=mapSheet;
    file.onchange=async()=>{
      const selected=file.files[0];
      mapping.hidden=preview.hidden=issues.hidden=true;
      headers.parentElement.hidden=sheet.parentElement.hidden=true;
      workbook=null;
      valid=false;
      if(confirm) confirm.checked=false;
      sync();
      displayError(error,'');
      displayError(status,selected?'Читаем файл…':'');
      if(!selected) return;
      try {
        const {readWorkbook}=await import('./spreadsheet.js');
        const result=await readWorkbook(selected,{catalog:true});
        if(!dialog.open || !file.isConnected || file.files[0]!==selected) return;
        workbook=result;
        sheet.replaceChildren(...result.names.map(name=>new Option(name,name)));
        sheet.parentElement.hidden=result.names.length<2;
        headers.parentElement.hidden=false;
        mapSheet();
      } catch(problem) {
        if(!dialog.open || !file.isConnected || file.files[0]!==selected) return;
        displayError(status,'');
        displayError(error,problem.message || 'Не удалось прочитать файл.');
      }
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled) return;
      saving=true;
      sync();
      try {
        await api('/api/catalog','PUT',{version:current.version,confirmReplace:confirm?.checked===true,products});
        if(form.isConnected && dialog.open) dialog.close();
        if(host.isConnected) render(host);
        showNotice('Каталог сохранён.');
      } catch(problem) {
        displayError(error,msg(problem));
      } finally {saving=false;sync();}
    };
  }

  async function pick(addPositions) {
    openDialog('Выбрать из каталога',field('catalog-picker-search','Поиск товара','',{placeholder:'Название или артикул…'})+
      '<div id="catalog-picker-list" class="results" role="group" aria-label="Товары"><p class="muted">Загрузка…</p></div>'+
      '<p class="error" id="catalog-picker-error" role="status" hidden></p><div class="form-actions">'+
      '<button type="button" class="btn primary" id="catalog-add" disabled>Добавить выбранные (0)</button></div>');
    const input=dialog.querySelector('#catalog-picker-search');
    const list=dialog.querySelector('#catalog-picker-list');
    const add=dialog.querySelector('#catalog-add');
    const error=dialog.querySelector('#catalog-picker-error');
    const selected=new Set();
    input.focus();
    try {
      const {products}=await api('/api/catalog');
      if(!input.isConnected || !dialog.open) return;
      function update() {
        const found=products.map((item,index)=>({item,index})).filter(({item})=>matches(item,input.value));
        list.innerHTML=found.length ? found.map(({item,index})=>'<label class="result catalog-choice"><input type="checkbox" value="'+index+'"'+
          (selected.has(index)?' checked':'')+'><span>'+escape(item.name)+
          (item.sku?'<small>Артикул '+escape(item.sku)+'</small>':'')+'</span></label>').join('') :
          '<p class="muted">'+(products.length?'Товары не найдены.':'Каталог пуст. Загрузите Excel в разделе «Каталог товаров».')+'</p>';
      }
      input.oninput=update;
      list.onchange=event=>{
        const index=Number(event.target.value);
        if(event.target.checked) selected.add(index);
        else selected.delete(index);
        add.textContent='Добавить выбранные ('+selected.size+')';
        add.disabled=!selected.size;
        displayError(error,'');
      };
      add.onclick=()=>{
        try {
          addPositions(products.filter((_,index)=>selected.has(index)).map(item=>({name:item.name,unit:item.unit,qty:'',price:''})));
        } catch(problem) {displayError(error,problem.message);}
      };
      update();
    } catch(problem) {
      list.replaceChildren();
      displayError(error,msg(problem));
    }
  }

  return {render,pick};
}
