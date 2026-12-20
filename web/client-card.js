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
  const editButton=(id,existing,label)=>'<button class="btn" type="button" id="'+id+'" aria-label="'+
    (existing?'Изменить ':'Добавить ')+label+'" aria-expanded="false">'+(existing?'Изменить':'Добавить')+'</button>';
  const canAttach=pickup ? (!same||canManage) : canManage;
  return '<section class="client-card-section"><header class="client-card-section-head"><h3>Накладная</h3>'+
      (canAttach?editButton('card-edit-waybill',same,'накладную'):'')+'</header><div id="card-waybill-editor"></div>'+
    (waybill?'<div class="client-waybill"><div><strong>'+e(waybill.file_name)+'</strong><div class="muted">'+(same?'Накладная текущей заявки':pickup?'У этой заявки пока нет файла. Ниже ссылка на накладную из другой заявки клиента':'Последняя накладная клиента')+' · заявка №'+e(waybill.number)+'</div></div>'+
      '<a class="btn" href="/api/pickups/'+safeId(waybill.id)+'/file" download>'+download+' Скачать накладную</a></div>':'<p class="muted">Накладная пока не приложена.</p>')+
    '</section><section class="client-card-section"><h3>История документов</h3>'+output+
    ((page||card.next!=null)?'<div class="form-actions">'+(page?'<button class="btn" id="card-prev" type="button">Назад</button>':'')+
      (card.next!=null?'<button class="btn" id="card-next" type="button">Следующие</button>':'')+'</div>':'')+'</section>';
}
