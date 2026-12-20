import { describeHistory } from '../telegram/client-history.mjs';
import { pickupAmount, pickupQuantity, pickupStatuses, pickupStages, pickupDisplayStage, pickupNextStage } from '../telegram/pickup-fields.mjs';

const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow' });
const rubles = new Intl.NumberFormat('ru-RU', { style:'currency', currency:'RUB' });
const time = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});
const status = item => pickupDisplayStage(item.stage ?? (item.collected ? 1 : 0));
const instructions = [
  ['Подтвердить забор','Укажите, сколько товара забрали.'],
  ['Принять на склад','Укажите, сколько товара фактически поступило.'],
  ['Подтвердить отгрузку','Укажите, куда отправили товар, и добавьте трек-номер, если он есть.'],
];
const pending = state => state === 'pending' || state === 'sending';
const delivery = { pending:'Уведомление ожидает отправки.', sending:'Уведомление отправляется.',
  sent:'Клиент уведомлён.' };
const deliveryText = row => row.delivery === 'failed' ?
  'Уведомление не доставлено. Статус «' + pickupStatuses[row.stage] + '» сохранён.' : delivery[row.delivery] || '';

export async function waybillPayload(file) {
  if(!file?.name||!file.size||file.size>2_500_000) throw Error('Выберите непустой файл размером до 2,5 МБ.');
  const data=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(Error('Не удалось открыть выбранный файл.'));
    reader.readAsDataURL(file);
  });
  return {name:file.name,data};
}

export function createPickupView({ api, dialog, openDialog, escape, field, button, displayError, msg, loading, showNotice, getClients }) {
  async function render(view, canManage) {
    const columns=canManage?6:5;
    view.innerHTML = '<section class="subpage" aria-label="Заявки на забор">' +
      (canManage ? '<div class="form-actions">' + button('На проверке',{id:'pickup-review'}) + button('Добавить забор',{id:'pickup-create',className:'primary'}) + '</div>' : '') +
      '<p class="muted">Откройте заявку и нажмите кнопку следующего этапа. После подтверждения клиент увидит обновление в Telegram.</p>' +
      '<div class="table-viewport" tabindex="0" role="region" aria-label="Таблица заявок"><table class="list pickup-list">' +
      '<thead><tr><th>Номер</th><th>Клиент</th><th>Дата</th><th>Место забора</th><th>Статус</th>' +
      (canManage?'<th class="pickup-actions">Действие</th>':'') + '</tr></thead>' +
      '<tbody><tr><td class="empty" colspan="'+columns+'">Загрузка…</td></tr></tbody></table></div>' +
      '<p class="error" role="status" hidden></p></section>';
    const review=view.querySelector('#pickup-review');
    if(review) review.onclick=()=>reviewList(view);
    const create = view.querySelector('#pickup-create');
    if (create) create.onclick = () => createDialog(view);
    const body = view.querySelector('tbody');
    try {
      const rows = await api('/api/pickups');
      if (!view.isConnected) return;
      body.innerHTML = rows.length ? rows.map(item =>
        '<tr><td><button class="btn" type="button" data-pickup="' + escape(item.id) + '">№' + escape(item.number) +
        '</button></td><td>' + escape(item.client_name) + '</td><td class="num">' + date.format(new Date(item.submitted)) +
        '</td><td>' + escape(item.address) + '</td><td>' + pickupStatuses[status(item)] +
        (item.delivery === 'failed' || item.failed_stage ? '<br><span class="error">Уведомление не доставлено</span>' : '') + '</td>' +
        (canManage?'<td class="pickup-actions"><button class="btn" type="button" data-pickup-remove="'+escape(item.id)+
          '" data-number="'+escape(item.number)+'" aria-label="Удалить заявку №'+escape(item.number)+'">Удалить</button></td>':'') + '</tr>').join('') :
        '<tr><td colspan="'+columns+'" class="empty">Заявок на забор пока нет.</td></tr>';
    } catch (error) {
      body.replaceChildren();
      displayError(view.querySelector('p.error'), msg(error));
    }
    body.onclick = event => {
      const remove=event.target.closest('[data-pickup-remove]');
      if (canManage && remove) return confirmRemoval(view,remove.dataset.pickupRemove,remove.dataset.number);
      const trigger = event.target.closest('[data-pickup]');
      if (!trigger) return;
      openDetail(trigger.dataset.pickup,{view,canManage});
    };
  }

  async function openDetail(id,{view,canManage=false,back,panel}={}) {
    openDialog('Заявка на забор', '<p id="pickup-loading" role="status">Загрузка…</p>');
    const pending = dialog.querySelector('#pickup-loading');
    try {
      const item=await api('/api/pickups/'+encodeURIComponent(id));
      if (dialog.open && pending.isConnected) detail(view,item,canManage,{back,panel});
    } catch (error) {
      if (dialog.open && pending.isConnected) displayError(pending,msg(error));
    }
  }

  async function reviewList(view,page=0) {
    view.innerHTML='<section class="subpage" aria-label="На проверке"><div class="form-actions">'+
      button('Все заявки',{id:'pickup-all'})+'</div><h2>На проверке</h2><div id="review-entries" role="region" aria-label="Записи из Telegram">Загрузка…</div></section>';
    view.querySelector('#pickup-all').onclick=()=>render(view,true);
    const entries=view.querySelector('#review-entries');
    try {
      const result=await api('/api/pickups/review?page='+page);
      if(!entries.isConnected) return;
      entries.innerHTML=(result.entries.length?'<ol class="pickup-history">'+result.entries.map((entry,index)=>{
        const row=describeHistory(entry);
        return '<li><strong>'+escape(entry.client_name)+'</strong> · '+escape(row.date)+'<div>'+escape(row.heading)+'</div><div>'+
          escape(row.details)+'</div><div>'+escape(row.source)+'</div>'+
          button('Проверить запись',{id:'review-entry-'+index})+'</li>';
      }).join('')+'</ol>':'<p>Записей на проверке нет.</p>')+
        '<div class="form-actions">'+(page?button('Предыдущие',{id:'review-prev'}):'')+
        (result.next!==null?button('Следующие',{id:'review-next'}):'')+'</div>';
      result.entries.forEach((entry,index)=>{
        entries.querySelector('#review-entry-'+index).onclick=()=>reviewRecord(entry,entry.client_id,()=>reviewList(view,page));
      });
      entries.querySelector('#review-prev')?.addEventListener('click',()=>reviewList(view,page-1));
      entries.querySelector('#review-next')?.addEventListener('click',()=>reviewList(view,result.next));
    } catch(error) {
      if(entries.isConnected) entries.textContent=msg(error);
    }
  }

  async function reviewRecord(entry,clientId,onSaved) {
    const row=describeHistory(entry);
    openDialog('Проверка записи из Telegram','<p>'+escape(row.date+' · '+row.heading)+'</p><p>'+escape(row.details)+
      '</p><p class="muted">Привязка сохранит запись в истории. Фактический этап подтверждается в карточке заявки.</p>'+
      '<div id="review-order-options" role="region" aria-label="Выбор заявки">Загрузка…</div>');
    const target=dialog.querySelector('#review-order-options');
    try {
      const orders=await api('/api/pickups/review/'+encodeURIComponent(clientId)+'/orders');
      if(!target.isConnected||!dialog.open) return;
      if(!orders.length) {
        target.textContent='У клиента пока нет заявок. Запись останется на проверке.';
        return;
      }
      const hint=entry.evidence?.number;
      target.innerHTML='<form><div class="field"><label for="review-order">Заявка клиента</label>'+
        '<select class="input" id="review-order" name="number" required><option value="">Выберите заявку</option>'+
        orders.map(order=>'<option value="'+escape(order.number)+'"'+(hint===order.number?' selected':'')+'>'+
          escape('№'+order.number+' · '+date.format(new Date(order.submitted))+' · '+pickupStatuses[order.stage])+'</option>').join('')+
        '</select></div><p class="error" role="status" hidden></p><div class="form-actions">'+
        button('Подтвердить привязку',{type:'submit',className:'primary'})+'</div></form>';
      const form=target.querySelector('form');
      form.onsubmit=event=>{
        event.preventDefault();
        loading(event.submitter,'Сохранение…',async()=>{
          try {
            const [chat,message,position]=entry.key.split(':');
            await api('/api/pickups/review','POST',{chat,message,position:Number(position),number:form.elements.number.value});
            if(!form.isConnected||!dialog.open) return;
            dialog.close();
            showNotice('Запись добавлена в историю заявки.');
            onSaved();
          } catch(error) {displayError(form.querySelector('p.error'),msg(error));}
        });
      };
    } catch(error) {
      if(target.isConnected) target.textContent=msg(error);
    }
  }

  function confirmRemoval(view,id,number) {
    openDialog('Удалить заявку №'+escape(number)+'?', '<p>Заявка, её этапы и приложенная накладная будут удалены.</p>'+
      '<p class="error" role="status" hidden></p><div class="form-actions">'+
      button('Отмена',{id:'pickup-cancel-remove'})+button('Удалить',{id:'pickup-confirm-remove',className:'danger'})+'</div>');
    const cancel=dialog.querySelector('#pickup-cancel-remove');
    const confirm=dialog.querySelector('#pickup-confirm-remove');
    const error=dialog.querySelector('p.error');
    cancel.onclick=()=>dialog.close();
    cancel.focus();
    confirm.onclick=()=>loading(confirm,'Удаление…',async()=>{
      try {
        await api('/api/pickups/'+id+'/remove','POST');
        if (dialog.open && confirm.isConnected) dialog.close();
        showNotice('Заявка №'+number+' удалена.');
        if (view.isConnected) void render(view,true);
      } catch (problem) {displayError(error,msg(problem));}
    });
  }

  function createDialog(view,{client:lockedClient,back}={}) {
    const clients = getClients();
    if (!lockedClient && !clients.length) {
      openDialog('Создать заявку', '<p>Сначала добавьте клиента в справочник.</p><a class="btn primary" href="#clients" id="pickup-open-clients">Перейти в клиенты</a>');
      dialog.querySelector('#pickup-open-clients').onclick = () => dialog.close();
      return;
    }
    const options = clients.map(client => '<option value="' + escape(client.id) + '">' +
      escape(client.name + (client.code ? ' · №' + client.code : '')) + '</option>').join('');
    openDialog('Создать заявку на забор', '<form id="pickup-create-form">' +
      (lockedClient ? '<div class="field"><span>Клиент</span><strong>'+escape(lockedClient.name)+
        (lockedClient.code?' · №'+escape(lockedClient.code):'')+'</strong></div>' :
        '<div class="field"><label for="pickup-client">Клиент</label><select class="input" id="pickup-client" name="clientId" required>' +
        '<option value="">Выберите клиента</option>' + options + '</select></div>') +
      field('address','Место забора','',{required:true,max:350}) +
      field('plannedDestination','Место назначения (необязательно)','',{max:350,placeholder:'Куда нужно доставить товар'}) +
      field('phone','Контактный номер','',{type:'tel',required:true,max:45,autocomplete:'tel'}) +
      '<div class="field"><label for="pickup-attachment">Накладная (необязательно)</label>' +
      '<input class="input file-input" id="pickup-attachment" name="attachment" type="file" aria-describedby="pickup-attachment-help">' +
      '<small id="pickup-attachment-help" class="muted">До 2,5 МБ.</small></div>' +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      (back?button('Назад к клиенту',{id:'pickup-create-back'}):'') +
      button('Создать заявку',{type:'submit',className:'primary'}) + '</div></form>');
    dialog.querySelector('#pickup-create-back')?.addEventListener('click',back);
    const form = dialog.querySelector('#pickup-create-form');
    const id = crypto.randomUUID();
    form.onsubmit = event => {
      event.preventDefault();
      loading(event.submitter,'Создаём…',async () => {
        const error = form.querySelector('p.error');
        displayError(error,'');
        const { clientId, address, phone, plannedDestination, attachment } = Object.fromEntries(new FormData(form));
        if (attachment.name && (!attachment.size || attachment.size > 2_500_000)) {
          displayError(error,'Выберите непустой файл размером до 2,5 МБ.');
          return;
        }
        try {
          const file=attachment.name?await waybillPayload(attachment):undefined;
          const created = await api('/api/pickups','POST',{id,clientId:lockedClient?.id??clientId,address,phone,plannedDestination,file});
          if (form.isConnected && dialog.open) {
            if (back) back(); else dialog.close();
          }
          showNotice('Заявка №' + created.number + ' создана.');
          if (view?.isConnected) void render(view,true);
        } catch (problem) { displayError(error,msg(problem)); }
      });
    };
  }

  function historyRows(item) {
    const rows = [{stage:0,confirmed:item.submitted,summary:''}];
    if (item.collected) rows.push({
      stage:1,confirmed:item.collected,delivery:item.delivery,
      summary:pickupQuantity(item.quantity) + ' ' + item.unit,
    });
    for (const step of item.stages || []) {
      if(step.stage===3)continue;
      const data = step.data;
      const summary = step.stage === 2 ? pickupQuantity(data.quantity) + ' из ' + pickupQuantity(item.quantity) +
        ' (' + item.unit + ')' + (data.reason ? '. Причина: ' + data.reason : '') :
        data.destination + (data.loadedQuantity ? ' · Загрузили: ' + pickupQuantity(data.loadedQuantity) + ' ' + item.unit : '') + (data.tracking ? ' · Трек-номер: ' + data.tracking : '');
      rows.push({...step,summary});
    }
    return rows;
  }

  function detail(view, item, canManage,{back,panel}={}) {
    const step = status(item);
    const next = instructions[step];
    const rows = historyRows(item);
    const received=rows.find(row=>row.stage===2);
    const progress='<ol class="pickup-progress" aria-label="Стадии заявки">'+pickupStages.map(index=>
      '<li'+(index===step?' aria-current="step"':'')+'>'+pickupStatuses[index]+(index===step?' <small>Текущий этап</small>':'')+'</li>').join('')+'</ol>';
    const stepFields = [
      () => field('quantity','Фактическое количество','',{required:true,max:19}) +
        field('unit','Единица измерения','шт.',{required:true,max:28}),
      () => '<p>Забрали: <strong>' + escape(pickupQuantity(item.quantity) + ' ' + item.unit) + '</strong>.</p>' +
        field('quantity','Фактически поступило','',{required:true,max:19}) +
        '<p id="pickup-difference" hidden></p><div id="pickup-reason" hidden>' + field('reason','Причина расхождения (необязательно)','',{max:350}) + '</div>',
      () => field('destination','Куда отправили',item.planned_destination??'',{required:true,max:350}) + field('tracking','Трек-номер (необязательно)','',{max:120}) +
        field('loadedQuantity','Сколько загрузили ('+item.unit+', необязательно)','',{max:19}),
    ];
    const price = item.price == null ? 'Цена не выставлена.' : 'Цена: ' + rubles.format(item.price);
    const priceControls = item.canSetPrice ? '<div class="form-actions">' +
      button(item.price == null ? 'Выставить цену' : 'Изменить цену',{id:'pickup-price-edit'}) +
      '</div><form id="pickup-price" hidden>' + field('price','Цена, ₽',item.price ?? '',{required:true,max:15}) +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      button('Сохранить цену',{type:'submit',className:'primary'}) + '</div></form>' : '';
    const destinationControls=canManage && step!==4 ? '<div class="form-actions">'+
      button(item.planned_destination?'Изменить место назначения':'Указать место назначения',{id:'pickup-destination-edit'})+
      '</div><form id="pickup-destination-form" hidden>'+field('plannedDestination','Место назначения',item.planned_destination??'',{max:350})+
      '<p class="error" role="status" hidden></p><div class="form-actions">'+
      button('Сохранить место назначения',{type:'submit',className:'primary'})+'</div></form>' : '';
    openDialog('Заявка №' + escape(item.number),
      (back?'<div class="form-actions">'+button('Назад к клиенту',{id:'pickup-detail-back'})+'</div>':'')+
      '<dl class="pickup-details"><dt>Клиент</dt><dd>' + escape(item.client_name) +
      '</dd><dt>Место забора</dt><dd>' + escape(item.address) +
      '</dd><dt>Место назначения</dt><dd>' + escape(item.planned_destination || 'Не указано') +
      '</dd><dt>Контактный номер</dt><dd>' + escape(item.phone) +
      '</dd><dt>Текущий этап</dt><dd>' + pickupStatuses[step] + '</dd></dl>' + destinationControls + progress +
      (received?'<p><strong>Фактическая приёмка</strong> · '+escape(time.format(new Date(received.confirmed)))+' · '+
        escape(pickupQuantity(received.data.quantity)+' '+item.unit)+'</p>':'')+'<p>' + escape(price) + '</p>' + priceControls +
      (item.file_name ? '<p><a class="btn" href="/api/pickups/' + escape(item.id) + '/file" download>Скачать накладную</a> <span>' +
      escape(item.file_name) + '</span></p>' : '<p class="muted">Накладная не приложена.</p><div class="form-actions">' +
      button('Прикрепить накладную',{id:'pickup-file-add'}) + '</div><form id="pickup-file-form" hidden>' +
      '<div class="field"><label for="pickup-existing-attachment">Файл накладной</label>' +
      '<input class="input file-input" id="pickup-existing-attachment" name="attachment" type="file" required aria-describedby="pickup-file-help">' +
      '<small id="pickup-file-help" class="muted">До 2,5 МБ. Файл сохранится только в этой заявке.</small></div>' +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      button('Сохранить накладную',{type:'submit',className:'primary'}) + '</div></form>') +
      (next ? '<div id="pickup-next"><p class="muted">' + next[1] + '</p><div class="form-actions">' +
      button(next[0],{id:'pickup-confirm',className:'primary'}) +
      '</div></div><form id="pickup-collect" hidden>' + stepFields[step]() +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      button('Сохранить',{type:'submit',className:'primary'}) + '</div></form>' : '') +
      '<section class="pickup-history" aria-label="История этапов"><h3>История этапов</h3><ol>' +
      rows.map(row => '<li><strong>' + pickupStatuses[row.stage] + '</strong> <time>' +
        escape(time.format(new Date(row.confirmed))) + '</time>' +
        (row.summary ? '<div>' + escape(row.summary) + '</div>' : '') +
        '<div data-stage-delivery="' + row.stage + '" role="status">' + deliveryText(row) + '</div></li>').join('') +
      '</ol></section>');
    dialog.querySelector('#pickup-detail-back')?.addEventListener('click',back);
    const destinationForm=dialog.querySelector('#pickup-destination-form');
    if(destinationForm){
      const edit=dialog.querySelector('#pickup-destination-edit');
      edit.onclick=()=>{
        edit.parentElement.hidden=true;
        destinationForm.hidden=false;
        destinationForm.elements.plannedDestination.focus();
      };
      destinationForm.onsubmit=event=>{
        event.preventDefault();
        const error=destinationForm.querySelector('p.error');
        displayError(error,'');
        loading(event.submitter,'Сохраняем…',async()=>{
          try {
            const saved=await api('/api/pickups/'+item.id+'/destination','POST',{plannedDestination:destinationForm.elements.plannedDestination.value});
            showNotice('Место назначения сохранено.');
            if(dialog.open&&destinationForm.isConnected) detail(view,{...item,...saved},canManage,{back});
          } catch(problem) {displayError(error,msg(problem));}
        });
      };
      if(panel==='destination')edit.click();
    }
    const priceForm = dialog.querySelector('#pickup-price');
    if (priceForm) {
      dialog.querySelector('#pickup-price-edit').onclick = event => {
        event.currentTarget.parentElement.hidden = true;
        priceForm.hidden = false;
        priceForm.elements.price.focus();
      };
      priceForm.onsubmit = event => {
        event.preventDefault();
        loading(event.submitter,'Сохранение…',async () => {
          try {
            const saved = await api('/api/pickups/' + item.id + '/price','POST',{price:priceForm.elements.price.value});
            if (dialog.open && priceForm.isConnected) detail(view,{...item,...saved},canManage,{back});
          } catch (error) { displayError(priceForm.querySelector('p.error'),msg(error)); }
        });
      };
    }
    const waybillForm=dialog.querySelector('#pickup-file-form');
    if(waybillForm){
      const input=waybillForm.elements.attachment;
      dialog.querySelector('#pickup-file-add').onclick=event=>{
        event.currentTarget.parentElement.hidden=true;
        waybillForm.hidden=false;
        input.focus();
      };
      waybillForm.onsubmit=event=>{
        event.preventDefault();
        const error=waybillForm.querySelector('p.error');
        displayError(error,'');
        loading(event.submitter,'Прикрепляем…',async()=>{
          try {
            const file=await waybillPayload(input.files[0]);
            const saved=await api('/api/pickups/'+item.id+'/file','POST',{file});
            showNotice('Накладная прикреплена к заявке №'+item.number+'.');
            if(dialog.open&&waybillForm.isConnected) detail(view,{...item,...saved},canManage,{back});
          } catch(problem){displayError(error,problem?.message||msg(problem));}
        });
      };
    }
    if(panel==='file')dialog.querySelector('#pickup-file-add')?.click();
    const timeline = dialog.querySelector('.pickup-history');
    async function refresh() {
      if (!dialog.open || !timeline.isConnected) return;
      try {
        const recent = historyRows(await api('/api/pickups/' + item.id));
        if (!dialog.open || !timeline.isConnected) return;
        for (const row of recent) {
          const state = timeline.querySelector('[data-stage-delivery="' + row.stage + '"]');
          if (state) state.textContent = deliveryText(row);
        }
        if (recent.some(row => pending(row.delivery))) setTimeout(refresh,4000);
        else if (view?.isConnected) void render(view,canManage);
      } catch {
        if (timeline.isConnected && dialog.open) setTimeout(refresh,8000);
      }
    }
    if (rows.some(row => pending(row.delivery))) setTimeout(refresh,4000);
    const form = dialog.querySelector('#pickup-collect');
    if (!form) return;
    dialog.querySelector('#pickup-confirm').onclick = () => {
      dialog.querySelector('#pickup-next').hidden = true;
      form.hidden = false;
      form.querySelector('input').focus();
    };
    if (step === 1) {
      const difference = form.querySelector('#pickup-difference');
      const reason = form.querySelector('#pickup-reason');
      form.elements.quantity.oninput = () => {
        const value = pickupAmount(form.elements.quantity.value,true);
        const mismatch = value != null && Number(value) !== Number(item.quantity);
        difference.hidden = reason.hidden = !mismatch;
        form.elements.reason.disabled = !mismatch;
        difference.textContent = mismatch ? 'Расхождение: забрали ' + pickupQuantity(item.quantity) +
          ', поступило ' + pickupQuantity(value) + ' (' + item.unit + ').' : '';
      };
    }
    form.onsubmit = event => {
      event.preventDefault();
      loading(event.submitter,'Сохранение…',async () => {
        try {
          const data = Object.fromEntries(new FormData(form));
          const path = '/api/pickups/' + item.id;
          await api(path + (step === 0 ? '/collect' : '/stage'),'POST',step === 0 ? data : {...data,stage:pickupNextStage(step)});
          if (dialog.open && form.isConnected) {
            const updated = await api(path);
            if (dialog.open && form.isConnected) detail(view,updated,canManage,{back});
          }
          if (view?.isConnected) void render(view,canManage);
        } catch (error) { displayError(form.querySelector('p.error'), msg(error)); }
      });
    };
  }

  function invite(client) {
    openDialog('Приглашение для Telegram','<p id="pickup-invite-content" role="status">Проверяем права…</p>');
    const pending = dialog.querySelector('#pickup-invite-content');
    api('/api/pickups/access').then(({allowed}) => {
      if (!pending.isConnected || !dialog.open) return;
      openDialog('Приглашение для Telegram','<form id="pickup-invite-form"><p>' + escape(client.name) + '</p>' +
        (allowed ? '<p>Ссылка действует 24 часа и привязывает Telegram к карточке клиента один раз.</p>' :
        '<p>Отправьте боту в личном чате команду <code>/pickup_access</code> и введите полученный код.</p>' +
        field('code','Код из Telegram','',{required:true,max:64})) +
        '<p class="error" role="status" hidden></p><div class="form-actions">' +
        button('Создать приглашение',{type:'submit',className:'primary'}) + '</div></form>');
      const form = dialog.querySelector('#pickup-invite-form');
      form.onsubmit = event => {
        event.preventDefault();
        loading(event.submitter,'Создание…',async () => {
          try {
            if (form.elements.code) {
              await api('/api/pickups/access','POST',{ code:form.elements.code.value.trim() });
              form.elements.code.closest('.field').remove();
            }
            const result = await api('/api/pickups/invite','POST',{clientId:client.id});
            if (!form.isConnected || !dialog.open) return;
            openDialog('Приглашение готово','<p>Передайте ссылку клиенту. Она действует 24 часа и используется один раз.</p>' +
              field('invite-link','Ссылка для клиента',result.url) +
              '<div class="form-actions">' + button('Скопировать',{id:'copy-invite',className:'primary'}) + '</div>');
            const link = dialog.querySelector('#invite-link');
            link.readOnly = true;
            const copy = dialog.querySelector('#copy-invite');
            copy.onclick = async () => {
              try {await navigator.clipboard.writeText(link.value); copy.textContent='Скопировано';}
              catch {link.focus();link.select();}
            };
            link.focus();
            link.select();
          } catch (error) { displayError(form.querySelector('p.error'),msg(error)); }
        });
      };
    }, error => {
      if (pending.isConnected && dialog.open) displayError(pending,msg(error));
    });
  }
  return { render, invite, reviewRecord, createDialog, openDetail };
}
