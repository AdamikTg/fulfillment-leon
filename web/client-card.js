import {pickupQuantity,pickupStatuses,pickupStages,pickupDisplayStage} from '../telegram/pickup-fields.mjs';
import {dateText,money} from '../src/shared.js';

const path=[
  '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6m-6 4h6"/>',
  '<path d="M3 6h12v10H3zM15 10h4l2 3v3h-6"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  '<path d="m3 10 9-6 9 6v10H3zM8 20v-7h8v7m-8-4h8"/>',
  '<path d="M4 12h15m-6-6 6 6-6 6M4 6v12"/>'
];
const arrow='<svg class="client-stage-arrow" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h9m-4-4 4 4-4 4"/></svg>';
const icon=i=>'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path[i]+'</svg>';
const stamp=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});

export function renderClientCard(card,{escape:e,download='',page=0,canManage=false}){
  const pickup=card.pickup, waybill=card.waybill;
  const quantity=(qty,unit)=>qty==null||qty===''?'':pickupQuantity(qty)+(unit?' '+unit:'');
  const line=(label,value)=>value?'<div><dt>'+e(label)+'</dt><dd>'+e(value)+'</dd></div>':'';
  const pipeline=pickup?'<div class="client-pickup-ref"><strong>Заявка №'+e(pickup.number)+'</strong>'+(pickup.address?' <span>'+e(pickup.address)+'</span>':'')+'</div>'+
    (pickup.planned_destination?'<p><strong>Место назначения:</strong> '+e(pickup.planned_destination)+'</p>':'')+
    '<ol class="client-pipeline">'+pickupStages.map((i,position)=>{
      const title=pickupStatuses[i];
      const step=pickup.stages?.find(row=>Number(row.stage)===i), data=step?.data??{}, unit=pickup.unit;
      const at=i===0?pickup.submitted:i===1?pickup.collected:step?.confirmed;
      const current=i===pickupDisplayStage(pickup.stage);
      let fields=i===1?line('Забрали',quantity(pickup.quantity,unit))+line('Комментарий',pickup.collected_comment):
        i===2?line('Приняли',quantity(data.quantity,unit))+line('Причина расхождения',data.reason)+line('Комментарий',data.comment):
        i===4?line('Куда отправили',data.destination)+line('Загрузили',quantity(data.loadedQuantity,unit))+line('Трек-номер',data.tracking)+line('Комментарий',data.comment):'';
      return '<li class="client-stage'+(current?' current':at?' done':'')+'"'+(current?' aria-current="step"':'')+'>'+
        (position?arrow:'')+'<span class="client-stage-icon">'+icon(position)+'</span><h4>'+e(title)+'</h4>'+
        (at?'<time datetime="'+e(at)+'">'+e(stamp.format(new Date(at)))+'</time>':'<small>Ожидает</small>')+
        (fields?'<dl>'+fields+'</dl>':'')+'</li>';
    }).join('')+'</ol>':'<p class="muted">У клиента пока нет заявок на забор.</p>';
  const safeId=id=>encodeURIComponent(id);
  const documents=card.documents??[];
  const output=documents.length?'<div class="table-viewport" tabindex="0" role="region" aria-label="Документы клиента"><table class="list client-documents"><thead><tr><th>Документ</th><th>Дата</th><th class="right">Сумма, ₽</th><th>Файл</th></tr></thead><tbody>'+
    documents.map(d=>'<tr><td>'+(d.type==='act'?'Акт':'Счёт')+' №'+e(d.number)+(d.legacy?' <small class="muted">по имени</small>':'')+
      '</td><td class="num">'+e(dateText(d.date))+'</td><td class="right num">'+e(money(d.total))+
      '</td><td><a class="btn" aria-label="Скачать PDF №'+e(d.number)+'" href="/api/pdf/'+safeId(d.id)+'" download>'+download+' PDF</a></td></tr>').join('')+
    '</tbody></table></div>':'<p class="muted">Документов пока нет.</p>';
  const same=!!pickup&&pickup.id===waybill?.id;
  const managePickup=canManage&&(!pickup||pickupDisplayStage(pickup.stage)!==4);
  const editButton=(id,existing,label)=>'<button class="btn" type="button" id="'+id+'" aria-label="'+
    (existing?'Изменить ':'Добавить ')+label+'" aria-expanded="false">'+(existing?'Изменить':'Добавить')+'</button>';
  const canAttach=pickup ? (!same||canManage) : canManage;
  return '<section class="client-card-section"><header class="client-card-section-head"><h3>Забор</h3>'+
    (managePickup?editButton('card-edit-pickup',!!pickup,'забор'):'')+'</header><div id="card-pickup-editor"></div>'+pipeline+
    (pickup?'<div class="form-actions"><button class="btn" type="button" id="card-open-pickup">Открыть заявку</button></div>':'')+'</section>'+
    '<section class="client-card-section"><header class="client-card-section-head"><h3>Накладная</h3>'+
      (canAttach?editButton('card-edit-waybill',same,'накладную'):'')+'</header><div id="card-waybill-editor"></div>'+
    (waybill?'<div class="client-waybill"><div><strong>'+e(waybill.file_name)+'</strong><div class="muted">'+(same?'Накладная текущей заявки':pickup?'У этой заявки пока нет файла. Ниже ссылка на накладную из другой заявки клиента':'Последняя накладная клиента')+' · заявка №'+e(waybill.number)+'</div></div>'+
      '<a class="btn" href="/api/pickups/'+safeId(waybill.id)+'/file" download>'+download+' Скачать накладную</a></div>':'<p class="muted">Накладная пока не приложена.</p>')+
    '</section><section class="client-card-section"><h3>История документов</h3>'+output+
    ((page||card.next!=null)?'<div class="form-actions">'+(page?'<button class="btn" id="card-prev" type="button">Назад</button>':'')+
      (card.next!=null?'<button class="btn" id="card-next" type="button">Следующие</button>':'')+'</div>':'')+'</section>';
}
