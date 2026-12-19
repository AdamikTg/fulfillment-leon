import { CATALOG_BYTE_LIMIT, CATALOG_LIMIT, normalizeProductName } from '../src/catalog.js';
import { DEFAULT_UNIT } from '../src/shared.js';
import { readCatalog } from './catalog-import.js';
import { mergeStock, stockFields, stockIssues, withStock } from './catalog-stock.js';

const importLabel='Загрузить Excel / Google Таблицы';
const rowIcon=path=>'<svg aria-hidden="true" focusable="false" width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>';
const editIcon=rowIcon('m3 13 3.2-.7L13 5.5a1.5 1.5 0 0 0-2.1-2.1L4 10.3 3 13Zm6.8-8.2 2.1 2.1');
const deleteIcon=rowIcon('m4 4 8 8m0-8-8 8');
const matches=(item,query)=>normalizeProductName(item.name).toLocaleLowerCase('ru').includes(normalizeProductName(query).toLocaleLowerCase('ru')) ||
  item.sku.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')) ||
  (/^#?[0-9]+$/.test(query.trim()) && stockFields(item).client.replace(/^0+/,'')===query.trim().replace(/^#?0*/,''));

export function createCatalog({api,dialog,openDialog,escape,field,button,displayError,msg,showNotice}) {
  async function render(host) {
    host.innerHTML='<section class="subpage" aria-label="Общий каталог"><div class="list-toolbar">'+
      field('catalog-search','Поиск товара','',{placeholder:'Название, артикул или № клиента…'})+
      button(importLabel,{id:'upload-catalog'})+button('Добавить товар',{id:'add-product',className:'primary'})+
      '</div><div class="table-viewport" tabindex="0" role="region" aria-label="Таблица каталога"><table class="list catalog-table"><thead><tr>'+
      '<th scope="col">Название</th><th scope="col">Артикул</th><th scope="col">№ клиента</th><th scope="col">Остаток, шт.</th><th scope="col">Действия</th></tr></thead>'+
      '<tbody><tr><td class="empty" colspan="5">Загрузка…</td></tr></tbody></table></div><p class="error" role="status" hidden></p></section>';
    const search=host.querySelector('#catalog-search');
    const listing=host.querySelector('tbody');
    const upload=host.querySelector('#upload-catalog');
    const add=host.querySelector('#add-product');
    upload.disabled=add.disabled=true;
    try {
      const current=await api('/api/catalog');
      if(!host.isConnected) return;
      function update() {
        const products=current.products.map((item,index)=>({item,index})).filter(({item})=>matches(item,search.value));
        listing.innerHTML=products.length ? products.map(({item,index})=>'<tr><td class="catalog-name-cell"><span class="catalog-value" title="'+escape(item.name)+'">'+escape(item.name)+
          '</span></td><td class="catalog-meta"><span class="catalog-mobile-label" aria-hidden="true">Артикул</span><span class="catalog-value" title="'+escape(item.sku||'—')+'">'+escape(item.sku||'—')+
          '</span></td><td class="catalog-meta"><span class="catalog-mobile-label" aria-hidden="true">№ клиента</span><span class="catalog-value">'+escape(stockFields(item).client||'—')+
          '</span></td><td class="catalog-meta"><span class="catalog-mobile-label" aria-hidden="true">Остаток, шт.</span><span class="catalog-value">'+escape(stockFields(item).stock||'—')+'</span>'+
          '</td><td><div class="catalog-row-actions"><button type="button" class="btn flat" title="Изменить" data-edit="'+index+
          '" aria-label="Изменить '+escape(item.name)+'">'+editIcon+'</button><button type="button" class="btn flat" title="Удалить" data-delete="'+index+
          '" aria-label="Удалить '+escape(item.name)+'">'+deleteIcon+'</button></div></td></tr>').join('') :
          '<tr><td class="empty" colspan="5">'+(current.products.length?'Товары не найдены.':'Каталог пуст. Добавьте товар или загрузите Excel.')+'</td></tr>';
      }
      search.oninput=update;
      upload.onclick=()=>openImport(current,host);
      add.onclick=()=>editProduct(current,host);
      add.disabled=current.products.length>=CATALOG_LIMIT;
      if(add.disabled) add.title='В каталоге максимум '+CATALOG_LIMIT+' товаров.';
      listing.onclick=event=>{
        const action=event.target.closest('button');
        if(!action) return;
        if(action.hasAttribute('data-edit')) editProduct(current,host,Number(action.dataset.edit));
        else if(action.hasAttribute('data-delete')) deleteProduct(current,host,Number(action.dataset.delete));
      };
      upload.disabled=false;
      update();
    } catch(error) {
      listing.innerHTML='';
      displayError(host.querySelector('p.error'),msg(error));
    }
  }

  async function saveProducts(current,host,products,form,message) {
    const submit=form.querySelector('button[type="submit"]');
    if(submit.disabled) return;
    submit.disabled=true;
    displayError(form.querySelector('.error[role="status"]'),'');
    try {
      await api('/api/catalog','PUT',{version:current.version,confirmReplace:Boolean(current.version),products});
      if(form.isConnected && dialog.open) dialog.close();
      if(host.isConnected) render(host);
      showNotice(message);
    } catch(problem) {
      displayError(form.querySelector('.error[role="status"]'),msg(problem));
    } finally {submit.disabled=false;}
  }

  function editProduct(current,host,index=current.products.length) {
    const item=current.products[index];
    openDialog(item?'Изменить товар':'Добавить товар','<form>'+
      field('product-name','Название',item?.name,{required:true,max:240})+
      field('product-sku','Артикул',item?.sku,{max:200})+
      field('product-client','Номер клиента',stockFields(item).client,{max:10})+
      field('product-stock','Остаток, шт.',stockFields(item).stock,{max:12})+
      '<p class="error" role="status" hidden></p><div class="form-actions">'+
      button('Сохранить товар',{type:'submit',className:'primary'})+'</div></form>');
    const form=dialog.querySelector('form');
    form.querySelector('#product-name').focus();
    form.onsubmit=event=>{
      event.preventDefault();
      const name=form.querySelector('#product-name').value.trim();
      if(!name) {
        displayError(form.querySelector('.error[role="status"]'),'Введите название товара.');
        return;
      }
      const client=form.querySelector('#product-client').value.trim(),stock=form.querySelector('#product-stock').value.trim();
      const errors=(client!==''||stock!=='')?stockIssues(client,stock):[];
      if(errors.length) {displayError(form.querySelector('.error[role="status"]'),errors.join(', ')+'.');return;}
      const products=current.products.slice();
      products[index]=withStock({unit:'',extra:[],...item,name,sku:form.querySelector('#product-sku').value.trim()},client,stock);
      void saveProducts(current,host,products,form,item?'Товар обновлён.':'Товар добавлен.');
    };
  }

  function deleteProduct(current,host,index) {
    openDialog('Удалить товар?', '<form><p class="muted">«'+escape(current.products[index].name)+
      '» будет удалён из каталога.</p><p class="error" role="status" hidden></p><div class="form-actions">'+
      button('Отмена',{id:'cancel-product-delete'})+button('Удалить товар',{type:'submit',className:'danger'})+'</div></form>');
    const form=dialog.querySelector('form');
    form.querySelector('#cancel-product-delete').onclick=()=>dialog.close();
    form.querySelector('#cancel-product-delete').focus();
    form.onsubmit=event=>{
      event.preventDefault();
      void saveProducts(current,host,current.products.filter((_,position)=>position!==index),form,'Товар удалён.');
    };
  }

  function openImport(current,host) {
    const replacing=Boolean(current.products.length);
    openDialog(importLabel,'<form id="catalog-import"><p class="muted">До '+CATALOG_LIMIT+
      ' товаров. Для обновления остатков добавьте столбцы «Номер клиента» и «Остаток, шт.».</p>'+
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
        await api('/api/catalog','PUT',{version:current.version,confirmReplace:Boolean(current.version),products});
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
        const {products:found,issues:invalid,stockMode}=result;
        displayError(status,'Найдено товаров: '+found.length+'.');
        if(invalid.length) {
          issues.innerHTML='<ul class="error">'+invalid.map(line=>'<li>'+escape(line)+'</li>').join('')+'</ul>';
          issues.hidden=false;
          return;
        }
        if(!found.length) throw Error('Под заголовком названия нет товаров.');
        products=stockMode?mergeStock(current.products,found):found;
        if(products.length>CATALOG_LIMIT) throw Error('Максимум '+CATALOG_LIMIT+' товаров.');
        if(new TextEncoder().encode(JSON.stringify({version:current.version,products})).length>CATALOG_BYTE_LIMIT) {
          throw Error('Каталог слишком большой. Сократите длинные названия.');
        }
        if(!replacing && !stockMode) {
          await save();
          return;
        }
        submit.textContent=stockMode?'Обновить остатки':'Заменить каталог';
        displayError(status,stockMode?'Остатки для '+found.length+' позиций. После обновления в каталоге: '+products.length+'. Остальные товары сохранятся.':
          'Найдено товаров: '+products.length+'. При замене текущий каталог из '+current.products.length+' товаров будет удалён.');
        preview.innerHTML='<table class="list catalog-preview-table"><caption>Первые '+Math.min((stockMode?found:products).length,5)+' из '+(stockMode?found:products).length+'</caption>'+
          '<thead><tr><th>Название</th><th>Артикул</th><th>№ клиента</th><th>Остаток, шт.</th></tr></thead><tbody>'+
          (stockMode?found:products).slice(0,5).map(item=>'<tr><td>'+escape(item.name)+'</td><td>'+escape(item.sku || '—')+'</td><td>'+escape(stockFields(item).client||'—')+'</td><td>'+escape(stockFields(item).stock||'—')+'</td></tr>').join('')+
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
    openDialog('Выбрать из каталога',field('catalog-picker-search','Поиск товара','',{placeholder:'Название, артикул или № клиента…'})+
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
      if(!products.length) {
        input.parentElement.hidden=true;
        add.parentElement.hidden=true;
        list.innerHTML='<p class="muted">Каталог пуст. Добавьте товар вручную или загрузите таблицу.</p>'+
          '<p><a class="btn primary" href="#catalog">Перейти в каталог и загрузить товары</a></p>';
        list.querySelector('a').onclick=()=>dialog.close();
        list.querySelector('a').focus();
        return;
      }
      function update() {
        const found=products.map((item,index)=>({item,index})).filter(({item})=>matches(item,input.value));
        list.innerHTML=found.length ? found.map(({item,index})=>'<label class="result catalog-choice"><input type="checkbox" value="'+index+'"'+
          (selected.has(index)?' checked':'')+'><span>'+escape(item.name)+
          (item.sku?'<small>Артикул '+escape(item.sku)+'</small>':'')+(stockFields(item).client?'<small>Клиент №'+escape(stockFields(item).client)+'</small>':'')+'</span></label>').join('') :
          '<p class="muted">Товары не найдены.</p>';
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
          addPositions(products.filter((_,index)=>selected.has(index)).map(item=>({name:item.name,unit:item.unit || DEFAULT_UNIT,qty:'',price:''})));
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
