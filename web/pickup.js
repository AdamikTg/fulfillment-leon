const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow' });
const rubles = new Intl.NumberFormat('ru-RU', { style:'currency', currency:'RUB' });
const status = item => item.collected ? 'Забрали' : 'Принята';
const delivery = { pending:'Уведомление ожидает отправки.', sending:'Уведомление отправляется.',
  sent:'Клиент уведомлён.', failed:'Уведомление не доставлено. Статус «Забрали» сохранён.' };

export function createPickupView({ api, dialog, openDialog, escape, field, button, displayError, msg, loading, showNotice, getClients }) {
  async function render(view, canManage) {
    view.innerHTML = '<section class="subpage" aria-label="Заявки на забор">' +
      (canManage ? '<div class="form-actions">' + button('Создать заявку',{id:'pickup-create',className:'primary'}) + '</div>' : '') +
      '<div class="table-viewport" tabindex="0" role="region" aria-label="Таблица заявок"><table class="list pickup-list">' +
      '<thead><tr><th>Номер</th><th>Клиент</th><th>Дата</th><th>Место забора</th><th>Статус</th></tr></thead>' +
      '<tbody><tr><td class="empty" colspan="5">Загрузка…</td></tr></tbody></table></div>' +
      '<p class="error" role="status" hidden></p></section>';
    const create = view.querySelector('#pickup-create');
    if (create) create.onclick = () => createDialog(view);
    const body = view.querySelector('tbody');
    try {
      const rows = await api('/api/pickups');
      if (!view.isConnected) return;
      body.innerHTML = rows.length ? rows.map(item =>
        '<tr><td><button class="btn" type="button" data-pickup="' + escape(item.id) + '">№' + escape(item.number) +
        '</button></td><td>' + escape(item.client_name) + '</td><td class="num">' + date.format(new Date(item.submitted)) +
        '</td><td>' + escape(item.address) + '</td><td>' + status(item) +
        (item.delivery === 'failed' ? '<br><span class="error">Уведомление не доставлено</span>' : '') + '</td></tr>').join('') :
        '<tr><td colspan="5" class="empty">Заявок на забор пока нет.</td></tr>';
    } catch (error) {
      body.replaceChildren();
      displayError(view.querySelector('p.error'), msg(error));
    }
    body.onclick = event => {
      const trigger = event.target.closest('[data-pickup]');
      if (!trigger) return;
      openDialog('Заявка на забор', '<p id="pickup-loading" role="status">Загрузка…</p>');
      const pending = dialog.querySelector('#pickup-loading');
      api('/api/pickups/' + trigger.dataset.pickup).then(item => {
        if (dialog.open && pending.isConnected) detail(view, item, canManage);
      }, error => {
        if (dialog.open && pending.isConnected) displayError(pending, msg(error));
      });
    };
  }

  function createDialog(view) {
    const clients = getClients();
    if (!clients.length) {
      openDialog('Создать заявку', '<p>Сначала добавьте клиента в справочник.</p><a class="btn primary" href="#clients" id="pickup-open-clients">Перейти в клиенты</a>');
      dialog.querySelector('#pickup-open-clients').onclick = () => dialog.close();
      return;
    }
    const options = clients.map(client => '<option value="' + escape(client.id) + '">' +
      escape(client.name + (client.inn ? ' · ' + client.inn : '')) + '</option>').join('');
    openDialog('Создать заявку на забор', '<form id="pickup-create-form">' +
      '<div class="field"><label for="pickup-client">Клиент</label><select class="input" id="pickup-client" name="clientId" required>' +
      '<option value="">Выберите клиента</option>' + options + '</select></div>' +
      field('address','Место забора','',{required:true,max:350}) +
      field('phone','Контактный номер','',{type:'tel',required:true,max:45,autocomplete:'tel'}) +
      '<div class="field"><label for="pickup-attachment">Накладная (необязательно)</label>' +
      '<input class="input file-input" id="pickup-attachment" name="attachment" type="file" aria-describedby="pickup-attachment-help">' +
      '<small id="pickup-attachment-help" class="muted">До 2,5 МБ.</small></div>' +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      button('Создать заявку',{type:'submit',className:'primary'}) + '</div></form>');
    const form = dialog.querySelector('#pickup-create-form');
    const id = crypto.randomUUID();
    form.onsubmit = event => {
      event.preventDefault();
      loading(event.submitter,'Создаём…',async () => {
        const error = form.querySelector('p.error');
        displayError(error,'');
        const { clientId, address, phone, attachment } = Object.fromEntries(new FormData(form));
        if (attachment.name && (!attachment.size || attachment.size > 2_500_000)) {
          displayError(error,'Выберите непустой файл размером до 2,5 МБ.');
          return;
        }
        try {
          let file;
          if (attachment.name) {
            const data = await new Promise((resolve,reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.onerror = reject;
              reader.readAsDataURL(attachment);
            });
            file = { name: attachment.name, data };
          }
          const created = await api('/api/pickups','POST',{id,clientId,address,phone,file});
          if (form.isConnected && dialog.open) dialog.close();
          showNotice('Заявка №' + created.number + ' создана.');
          if (view.isConnected) void render(view,true);
        } catch (problem) { displayError(error,msg(problem)); }
      });
    };
  }

  function detail(view, item, canManage) {
    const price = item.price == null ? 'Цена не выставлена.' : 'Цена: ' + rubles.format(item.price);
    const priceControls = item.canSetPrice ? '<div class="form-actions">' +
      button(item.price == null ? 'Выставить цену' : 'Изменить цену',{id:'pickup-price-edit'}) +
      '</div><form id="pickup-price" hidden>' + field('price','Цена, ₽',item.price ?? '',{required:true,max:15}) +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      button('Сохранить цену',{type:'submit',className:'primary'}) + '</div></form>' : '';
    openDialog('Заявка №' + escape(item.number),
      '<dl class="pickup-details"><dt>Клиент</dt><dd>' + escape(item.client_name) +
      '</dd><dt>Место забора</dt><dd>' + escape(item.address) +
      '</dd><dt>Контактный номер</dt><dd>' + escape(item.phone) +
      '</dd><dt>Статус</dt><dd>' + status(item) + '</dd></dl><p>' + escape(price) + '</p>' + priceControls +
      (item.file_name ? '<p><a class="btn" href="/api/pickups/' + escape(item.id) + '/file" download>Скачать накладную</a> <span>' +
      escape(item.file_name) + '</span></p>' : '<p class="muted">Накладная не приложена.</p>') +
      (item.collected ? '<p>Забрали <strong>' + escape(Number(item.quantity).toLocaleString('ru-RU',{maximumFractionDigits:6})) +
      ' ' + escape(item.unit) + '</strong>.</p><p id="pickup-delivery" role="status">' + (delivery[item.delivery] || '') + '</p>' :
      '<div class="form-actions">' + button('Подтвердить забор',{id:'pickup-confirm',className:'primary'}) +
      '</div><form id="pickup-collect" hidden>' + field('quantity','Фактическое количество','',{required:true,max:19}) +
      field('unit','Единица измерения','шт.',{required:true,max:28}) +
      '<p class="error" role="status" hidden></p><div class="form-actions">' +
      button('Сохранить',{type:'submit',className:'primary'}) + '</div></form>'));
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
            if (dialog.open && priceForm.isConnected) detail(view,{...item,...saved},canManage);
          } catch (error) { displayError(priceForm.querySelector('p.error'),msg(error)); }
        });
      };
    }
    const form = dialog.querySelector('#pickup-collect');
    if (!form) {
      const state = dialog.querySelector('#pickup-delivery');
      async function refresh() {
        if (!dialog.open || !state.isConnected) return;
        try {
          const recent = await api('/api/pickups/' + item.id);
          if (!dialog.open || !state.isConnected) return;
          state.textContent = delivery[recent.delivery] || '';
          if (recent.delivery === 'pending' || recent.delivery === 'sending') setTimeout(refresh, 4000);
          else if (view.isConnected) void render(view,canManage);
        } catch { state.textContent = 'Не удалось обновить состояние уведомления. Откройте заявку ещё раз.'; }
      }
      if (item.delivery === 'pending' || item.delivery === 'sending') setTimeout(refresh, 4000);
      return;
    }
    dialog.querySelector('#pickup-confirm').onclick = event => {
      event.currentTarget.parentElement.hidden = true;
      form.hidden = false;
      form.elements.quantity.focus();
    };
    form.onsubmit = event => {
      event.preventDefault();
      loading(event.submitter,'Сохранение…',async () => {
        try {
          const saved = await api('/api/pickups/' + item.id + '/collect','POST',Object.fromEntries(new FormData(form)));
          if (dialog.open && form.isConnected) detail(view,{...item,...saved},canManage);
          if (view.isConnected) void render(view,canManage);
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
  return { render, invite };
}
