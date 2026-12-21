import {itemFileWarning,pickupLineTable} from './pickup-items.js';
import {documentIcon,invoiceIcon,renderWaybill} from './waybill-card.js';
import {dateText,money} from '../src/shared.js';

export function renderClientCard(card,{escape:e,download='',page=0,canManage=false}){
  const pickup=card.pickup, waybill=card.waybill;
  const safeId=id=>encodeURIComponent(id);
  const documents=card.documents??[];
  const output=documents.length?'<div class="table-viewport" tabindex="0" role="region" aria-label="Документы клиента"><table class="list client-documents"><thead><tr><th>Документ</th><th>Дата</th><th class="right">Сумма, ₽</th><th>Файл</th></tr></thead><tbody>'+
    documents.map(d=>'<tr><td>'+(d.type==='act'?'Акт':'Счёт')+' №'+e(d.number)+(d.legacy?' <small class="muted">по имени</small>':'')+
      '</td><td class="num">'+e(dateText(d.date))+'</td><td class="right num">'+e(money(d.total))+
      '</td><td><a class="btn" aria-label="Скачать PDF №'+e(d.number)+'" href="/api/pdf/'+safeId(d.id)+'" download>'+download+' PDF</a></td></tr>').join('')+
    '</tbody></table></div>':'<p class="muted">Документов пока нет.</p>';
  const same=!!pickup&&pickup.id===waybill?.id;
  const editButton=(existing)=>'<button class="btn" type="button" id="card-edit-waybill" aria-label="'+
    (existing?'Заменить файл накладной':'Добавить накладную')+'" aria-expanded="false">'+(existing?'Заменить файл':'Добавить')+'</button>';
  const canAttach=pickup ? (!same||canManage) : canManage;
  return '<section class="client-card-section client-files-panel"><header class="client-card-section-head"><h3>'+documentIcon+'Накладная</h3>'+
      (canAttach?editButton(same):'')+'</header><div id="card-waybill-editor"></div>'+
    (waybill?renderWaybill({id:waybill.id,name:waybill.file_name,meta:(same?'Накладная текущей заявки':pickup?'Накладная предыдущей заявки':'Последняя накладная клиента')+' · №'+waybill.number,escape:e}):'<p class="muted">Накладная пока не приложена.</p>')+
    (canManage&&waybill?'<div class="pickup-ocr-action"><button type="button" class="btn" id="card-items-recognize">Распознать накладную</button>'+
      '<button class="btn" type="button" id="card-edit-waybill-items" aria-expanded="false">Редактировать накладную</button></div>':'')+
    (waybill?'<section class="client-waybill-items"><header class="client-waybill-items-head"><h4>Позиции накладной</h4>'+
      (!canManage&&waybill.line_items?.length?'<button class="btn" type="button" id="card-edit-waybill-items" aria-expanded="false">'+
        'Внести принятое'+'</button>':'')+'</header>'+
      itemFileWarning(waybill)+pickupLineTable(waybill.line_items,e)+'<div id="card-waybill-items-editor"></div></section>':'')+
    '</section><section class="client-card-section client-files-panel"><h3>'+invoiceIcon+'История документов</h3>'+output+
    ((page||card.next!=null)?'<div class="form-actions">'+(page?'<button class="btn" id="card-prev" type="button">Назад</button>':'')+
      (card.next!=null?'<button class="btn" id="card-next" type="button">Следующие</button>':'')+'</div>':'')+'</section>';
}
