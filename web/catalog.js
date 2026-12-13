import { CATALOG_BYTE_LIMIT, CATALOG_LIMIT, normalizeProductName } from '../src/catalog.js';
import { readCatalog } from './catalog-import.js';

const importLabel='Загрузить Excel / Google Таблицы';
const matches=(item,query)=>normalizeProductName(item.name).toLocaleLowerCase('ru').includes(normalizeProductName(query).toLocaleLowerCase('ru')) ||
  item.sku.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru'));

export function createCatalog({api,dialog,openDialog,escape,field,button,displayError,msg,showNotice}) {
  async function render(host) {
    host.innerHTML='<section class="subpage" aria-label="Общий каталог"><div class="list-toolbar">'+
      field('catalog-search','Поиск товара','',{placeholder:'Название или артикул…'})+button(importLabel,{id:'upload-catalog',className:'primary'})+
      '</div><div class="table-viewport" tabindex="0" role="region" aria-label="Таблица каталога"><table class="list"><thead><tr>'+
      '<th>Название</th><th>Артикул</th></tr></thead>'+
      '<tbody><tr><td class="empty" colspan="2">Загрузка…</td></tr></tbody></table></div><p class="error" role="status" hidden></p></section>';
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
          '</td></tr>').join('') :
          '<tr><td class="empty" colspan="2">'+(current.products.length?'Товары не найдены.':'Каталог пуст. Загрузите Excel с товарами.')+'</td></tr>';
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
    const replacing=Boolean(current.version);
    openDialog(importLabel,'<form id="catalog-import"><p class="muted">До '+CATALOG_LIMIT+
      ' товаров. Названия и артикулы определяются автоматически.</p>'+
      '<div class="field"><label for="catalog-file">Файл Excel</label>'+
      '<input class="input file-input" id="catalog-file" type="file" accept=".xlsx,.xls"></div>'+
      '<p id="catalog-import-status" class="muted" role="status" hidden></p>'+
      '<div id="catalog-import-preview" class="table-viewport" tabindex="0" role="region" aria-label="Предпросмотр товаров" hidden></div>'+
      '<div id="catalog-import-issues" class="catalog-issues" hidden></div><p id="catalog-import-error" class="error" role="status" hidden></p>'+
      '<div class="form-actions"><button type="submit" class="btn primary" hidden disabled>'+
      (replacing?'Заменить каталог':'Повторить загрузку')+'</button></div></form>');
    const form=dialog.querySelector('#catalog-import');
    const file=form.querySelector('#catalog-file');
    const status=form.querySelector('#catalog-import-status');
    const preview=form.querySelector('#catalog-import-preview');
    const issues=form.querySelector('#catalog-import-issues');
    const error=form.querySelector('#catalog-import-error');
    const submit=form.querySelector('button[type=submit]');
    let products=[],saving=false;

    async function save() {
      if(saving || !products.length) return;
      saving=true;
      file.disabled=submit.disabled=true;
      displayError(error,'');
      try {
        await api('/api/catalog','PUT',{version:current.version,confirmReplace:replacing,products});
        if(form.isConnected && dialog.open) dialog.close();
        if(host.isConnected) render(host);
        showNotice('Каталог сохранён. Товаров: '+products.length+'.');
      } catch(problem) {
        displayError(error,msg(problem));
        submit.hidden=false;
        submit.disabled=false;
      } finally {
        saving=false;
        file.disabled=false;
      }
    }

    file.onchange=async()=>{
      const selected=file.files[0];
      products=[];
      preview.hidden=issues.hidden=submit.hidden=submit.disabled=true;
      displayError(error,'');
      displayError(status,selected?'Читаем файл…':'');
      if(!selected) return;
      const isCurrent=()=>dialog.open && file.isConnected && file.files[0]===selected;
      try {
        const {readWorkbook}=await import('./spreadsheet.js');
        const result=readCatalog(await readWorkbook(selected,{catalog:true}));
        if(!isCurrent()) return;
        const {products:found,issues:invalid}=result;
        displayError(status,'Найдено товаров: '+found.length+'.');
        if(invalid.length) {
          issues.innerHTML='<ul class="error">'+invalid.map(line=>'<li>'+escape(line)+'</li>').join('')+'</ul>';
          issues.hidden=false;
          return;
        }
        if(!found.length) throw Error('Под заголовком названия нет товаров.');
        if(found.length>CATALOG_LIMIT) throw Error('Максимум '+CATALOG_LIMIT+' товаров.');
        if(new TextEncoder().encode(JSON.stringify({version:current.version,products:found})).length>CATALOG_BYTE_LIMIT) {
          throw Error('Каталог слишком большой. Сократите длинные названия.');
        }
        products=found;
        if(!replacing) {
          await save();
          return;
        }
        displayError(status,'Найдено товаров: '+products.length+'. При замене текущий каталог из '+current.products.length+' товаров будет удалён.');
        preview.innerHTML='<table class="list catalog-preview-table"><caption>Первые '+Math.min(products.length,5)+' из '+products.length+'</caption>'+
          '<thead><tr><th>Название</th><th>Артикул</th></tr></thead><tbody>'+
          products.slice(0,5).map(item=>'<tr><td>'+escape(item.name)+'</td><td>'+escape(item.sku || '—')+'</td></tr>').join('')+
          '</tbody></table>';
        preview.hidden=submit.hidden=submit.disabled=false;
      } catch(problem) {
        if(!isCurrent()) return;
        displayError(status,'');
        displayError(error,problem.message || 'Не удалось прочитать файл.');
      }
    };
    form.onsubmit=event=>{
      event.preventDefault();
      if(!submit.disabled) void save();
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
