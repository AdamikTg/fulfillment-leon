import { test, expect } from '@playwright/test';
test.use({reducedMotion:'reduce'});

test('approved SVG launcher, desktop panel, mobile sheet and read-only inventory search',async ({page})=>{
  const external=[],catalogMethods=[];
  page.on('request',req=>{
    const url=new URL(req.url());
    if(!['127.0.0.1','localhost'].includes(url.hostname)) external.push(req.url());
    if(url.pathname==='/api/catalog') catalogMethods.push(req.method());
  });
  await page.route('**/api/catalog',async route=>{
    await route.fulfill({json:{products:[{name:'Тестовая коробка',sku:'BOX-01',extra:[['Номер клиента','07'],['Остаток, шт.','0']]},{name:'Стретч-плёнка',sku:'TEST-2',extra:[['Номер клиента','07']]},{name:'Тестовый пакет',sku:'TEST-3',extra:[['Номер клиента','07'],['Остаток, шт.','12']]}]}})
  });
  await page.goto('/');
  const launcher=page.getByRole('button',{name:'ИИ-ассистент',exact:true});
  await expect(launcher).toHaveCount(0);
  await page.route('**/api/session',route=>route.fulfill({json:{signedIn:true,role:'management'}}));
  await page.route('**/api/workspace',route=>route.fulfill({json:{clients:[],org:null,numbers:{invoice:'001',act:'001'}}}));
  await page.route('**/api/pickups',route=>route.fulfill({json:[]}));
  await page.route('**/api/pickups/access',route=>route.fulfill({json:{allowed:false}}));
  await page.reload();
  await expect(launcher).toBeVisible();
  expect(catalogMethods).toEqual([]);
  const dialog=page.getByRole('dialog',{name:'ИИ-ассистент'});
  for(const width of [1440,1100,1024,1000,960,900,881,880,800,768,767,390,320]) {
    await page.setViewportSize({width,height:800});
    await expect(launcher).toBeVisible();
    expect((await launcher.boundingBox()).width).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({width:1440,height:900});
  await expect(launcher.locator('svg')).toHaveCSS('color','rgb(181, 67, 31)');
  await expect(launcher.locator('span')).toBeVisible();
  await launcher.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Я учитываю до 20',{exact:false})).toHaveCount(0);
  const close=dialog.getByRole('button',{name:'Закрыть ассистента'});
  await expect(close).toBeFocused();
  await dialog.getByRole('button',{name:'Найти остаток товара'}).click();
  const query=dialog.getByRole('textbox',{name:'Поиск по каталогу'});
  await expect(query).toBeFocused();
  for(const value of ['№ 7','BOX-01','коробка']) {
    await query.fill(value);
    await query.press('Enter');
    await expect(dialog.getByText('Тестовая коробка')).toBeVisible();
    await expect(dialog.getByText('Остаток: 0 шт.')).toBeVisible();
    if(value==='№ 7') await expect(dialog.locator('.assistant-results li strong')).toHaveText(['Тестовый пакет','Стретч-плёнка','Тестовая коробка']);
  }
  await query.fill('неттакоготовара');
  await query.press('Enter');
  await expect(dialog.getByText('В каталоге ничего не найдено.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(launcher).toBeFocused();
  await page.setViewportSize({width:390,height:844});
  await expect(launcher.locator('span')).not.toBeVisible();
  await expect(launcher).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await launcher.click();
  await expect(dialog).toBeVisible();
  const m=await dialog.boundingBox();
  expect(m.width).toBe(390);
  await expect.poll(async()=>{const r=await dialog.boundingBox();return r.y+r.height;}).toBeLessThanOrEqual(846);
  await dialog.getByRole('link',{name:'Открыть заборы'}).click();
  await expect(page.getByRole('heading',{name:'Забор товара'})).toBeVisible();
  await expect(dialog).not.toBeVisible();
  expect(external).toEqual([]);
  expect(catalogMethods).toEqual(['GET','GET','GET','GET']);
});

test('chat requests stay on the site and show cited help and factual results',async ({page})=>{
  const questions=[];
  await page.route('**/api/session',route=>route.fulfill({json:{signedIn:true,role:'staff'}}));
  await page.route('**/api/workspace',route=>route.fulfill({json:{clients:[],org:null,numbers:{invoice:'001',act:'001'}}}));
  await page.route('**/api/assistant/ask',route=>{
    expect(route.request().method()).toBe('POST');
    const question=route.request().postDataJSON().question;
    questions.push(question);
    if(question.includes('остаток')) return route.fulfill({json:{kind:'stock',rows:[{name:'Тестовая коробка',client:'07',stock:'0'}],articles:[]}});
    return route.fulfill({json:{kind:'faq',articles:[{text:'Откройте «Историю» и нажмите «Скачать».',title:'История: скачивание PDF',href:'#history'}]}});
  });
  await page.goto('/');
  const launcher=page.getByRole('button',{name:'ИИ-ассистент',exact:true});
  await launcher.click();
  const dialog=page.getByRole('dialog',{name:'ИИ-ассистент'});
  const chat=dialog.getByRole('textbox',{name:'Ваш вопрос'});
  await expect(chat).toBeVisible();
  expect(questions).toEqual([]);
  await chat.fill('Как скачать счёт?');
  await dialog.getByRole('button',{name:'Отправить вопрос'}).click();
  await expect(dialog.getByText('Откройте «Историю» и нажмите «Скачать».')).toBeVisible();
  await expect(dialog.getByRole('link',{name:'История: скачивание PDF'})).toHaveAttribute('href','#history');
  await page.setViewportSize({width:390,height:844});
  await chat.fill('Какой остаток коробки у клиента №07?');
  await chat.press('Enter');
  await expect(dialog.getByText('Клиент №07 · Остаток: 0 шт.')).toBeVisible();
  await expect(dialog.getByText('Тестовая коробка')).toBeVisible();
  expect(questions).toHaveLength(2);
  await dialog.getByRole('button',{name:'Закрыть ассистента'}).click();
  await launcher.click();
  await expect(dialog.getByText('Тестовая коробка')).toBeVisible();
  await page.route('**/api/history',route=>route.fulfill({json:[]}));
  await dialog.getByRole('link',{name:'История: скачивание PDF'}).click();
  await expect(page.getByRole('heading',{name:'История',exact:true})).toBeVisible();
  await launcher.click();
  await expect(dialog.getByText('Тестовая коробка')).toBeVisible();
  await page.reload();
  await launcher.click();
  await expect(dialog.locator('.assistant-conversation')).toBeEmpty();
});

test('server endpoint requires a workspace session',async ({request})=>{
  const response=await request.post('/api/assistant/ask',{data:{question:'Как скачать счёт?'}});
  expect(response.status()).toBe(401);
});


test('typing dots while in flight and accessible progressive reveal',async ({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.route('**/api/session',route=>route.fulfill({json:{signedIn:true,role:'staff'}}));
  await page.route('**/api/workspace',route=>route.fulfill({json:{clients:[],org:null,numbers:{invoice:'001',act:'001'}}}));
  let resolveRequest;
  const gate=new Promise(resolve=>{resolveRequest=resolve;});
  const message='Синий свет рассеивается в атмосфере сильнее красного, поэтому без облаков мы чаще всего видим голубое небо.';
  await page.route('**/api/assistant/ask',async route=>{
    await gate;
    await route.fulfill({json:{kind:'general',message}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'ИИ-ассистент',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'ИИ-ассистент'});
  await dialog.getByRole('textbox',{name:'Ваш вопрос'}).fill('Почему небо голубое?');
  await dialog.getByRole('button',{name:'Отправить вопрос'}).click();
  await expect(dialog.locator('.assistant-typing i')).toHaveCount(3);
  await expect(dialog.getByRole('button',{name:'Отправить вопрос'})).toBeDisabled();
  resolveRequest();
  await expect(dialog.locator('.assistant-typing')).toHaveCount(0);
  await expect(dialog.locator('.assistant-answer .assistant-sr-only')).toHaveText(message);
  await expect(dialog.locator('.assistant-answer span[aria-hidden="true"]')).toHaveCount(0);
  await expect(dialog.locator('.assistant-answer p')).toHaveText(message);
});

test('full stock list has warm vector disclosure and expands without another request',async ({page})=>{
  const rows=Array.from({length:7},(_,i)=>({name:'Учебный товар '+(i+1),client:'26',stock:String(i)}));
  let asks=0;
  await page.route('**/api/session',route=>route.fulfill({json:{signedIn:true,role:'staff'}}));
  await page.route('**/api/workspace',route=>route.fulfill({json:{clients:[],org:null,numbers:{invoice:'001',act:'001'}}}));
  await page.route('**/api/assistant/ask',route=>{asks++;return route.fulfill({json:{
    kind:'stock',message:'Найдено 7 позиций.',rows:rows.slice(0,5),remaining:rows.slice(5),total:7,more:true,articles:[],
  }});});
  await page.goto('/');
  await page.getByRole('button',{name:'ИИ-ассистент',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'ИИ-ассистент'});
  await dialog.getByRole('textbox',{name:'Ваш вопрос'}).fill('Найди товары клиента 26');
  await dialog.getByRole('button',{name:'Отправить вопрос'}).click();
  const summary=dialog.locator('.assistant-full-list summary');
  await expect(summary).toHaveText('Открыть полный список (7)');
  await expect(summary).toHaveCSS('background-color','rgb(255, 237, 219)');
  await expect(summary.locator('svg')).toHaveCount(1);
  await expect(summary.locator('svg:first-child')).toHaveCount(1);
  await page.setViewportSize({width:390,height:844});
  expect((await summary.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await summary.click();
  await expect(summary).toHaveText('Свернуть список');
  await expect(dialog.getByText('Учебный товар 7')).toBeVisible();
  expect(asks).toBe(1);
  await summary.click();
  await expect(dialog.getByText('Учебный товар 7')).toBeHidden();
  await expect(summary.locator('svg')).toHaveCount(1);
});

test('follow-ups send the previous question and answer until page refresh',async ({page})=>{
  const sent=[];
  await page.route('**/api/session',route=>route.fulfill({json:{signedIn:true,role:'staff'}}));
  await page.route('**/api/workspace',route=>route.fulfill({json:{clients:[],org:null,numbers:{invoice:'001',act:'001'}}}));
  await page.route('**/api/assistant/ask',route=>{
    const data=route.request().postDataJSON();sent.push(data);
    return route.fulfill({json:{kind:'general',message:data.history.length?'Пояснение по предыдущему вопросу.':'Первый ответ.'}});
  });
  await page.goto('/');
  const launch=page.getByRole('button',{name:'ИИ-ассистент',exact:true});
  await launch.click();
  const dialog=page.getByRole('dialog',{name:'ИИ-ассистент'});
  const input=dialog.getByRole('textbox',{name:'Ваш вопрос'});
  await input.fill('Что такое FBO?');await input.press('Enter');
  await expect(dialog.getByText('Первый ответ.',{exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'Закрыть ассистента'}).click();
  await launch.click();
  await input.fill('А подробнее?');await input.press('Enter');
  await expect(dialog.getByText('Пояснение по предыдущему вопросу.',{exact:true})).toBeVisible();
  expect(sent[1].history).toEqual([{question:'Что такое FBO?',answer:'Первый ответ.'}]);
  await page.reload();await launch.click();
  await input.fill('А подробнее?');await input.press('Enter');
  await expect(dialog.getByText('Первый ответ.',{exact:true})).toBeVisible();
  expect(sent[2].history).toEqual([]);
});

test('assistant fills the actual document form, protects changes, and never saves a test invoice in history',async ({page})=>{
  const pass='assistant-invoice-test-password';
  await page.goto('/'); 
  await page.getByLabel('Пароль',{exact:true}).fill('test-setup-password');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.getByLabel('Временный пароль').fill('test-setup-password');
  await page.getByLabel('Новый пароль').fill(pass);
  await page.getByRole('button',{name:'Сменить пароль',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Новый документ'})).toBeVisible();
  expect((await page.request.put('/api/catalog',{data:{version:null,products:[
    {name:'Тестовая коробка',sku:'BOX-A',unit:'шт.',extra:[['Номер клиента','26'],['Остаток, шт.','12']]},
    {name:'Тестовый пакет',sku:'PKG-A',unit:'шт.',extra:[['Номер клиента','26'],['Остаток, шт.','35']]},
    {name:'Товар без остатка',sku:'ZERO',unit:'шт.',extra:[['Номер клиента','26'],['Остаток, шт.','0']]},
  ]}})).ok()).toBeTruthy();
  const launch=page.getByRole('button',{name:'ИИ-ассистент',exact:true});
  async function ask(question) {
    await launch.click();
    const input=page.getByRole('textbox',{name:'Ваш вопрос'});
    await input.fill(question);
    await input.press('Enter');
  }
  await page.goto('/#catalog');
  await ask('так а сделай счет с клиентом 26 и его товарами на сумму 10000 рублей просто для теста');
  await expect(page.getByRole('heading',{name:'Новый документ',exact:true})).toBeVisible();
  await expect(page.locator('#client-value')).toHaveText('Тестовый клиент №26');
  await expect(page.locator('#name-0')).toHaveValue('Тестовая коробка');
  await expect(page.locator('#name-1')).toHaveValue('Тестовый пакет');
  await expect(page.locator('#name-2')).toHaveCount(0);
  await expect(page.locator('#total')).toHaveText('10 000,00 ₽');
  await expect(page.getByRole('button',{name:'Сохранить и скачать PDF'})).toHaveCount(0);
  const downloading=page.waitForEvent('download');
  await page.getByRole('button',{name:'Скачать тестовый PDF'}).click();
  const pdf=await downloading;
  expect(pdf.suggestedFilename()).toContain('не для оплаты');
  expect(await pdf.failure()).toBeNull();
  expect(await (await page.request.get('/api/history')).json()).toEqual([]);
  expect((await page.request.post('/api/issue',{data:{testInvoice:true}})).status()).toBe(422);
  await page.getByRole('button',{name:'Начать новый документ'}).click();
  await page.locator('#basis').fill('Нельзя потерять');
  await ask('Сделай счёт клиенту 001: Упаковка 2 шт по 500 ₽; Доставка 1 услуга по 2 000 ₽');
  const replace=page.getByRole('dialog',{name:'Заменить текущий документ?'});
  await expect(replace).toBeVisible();
  await replace.getByRole('button',{name:'Оставить текущий'}).click();
  await expect(page.locator('#basis')).toHaveValue('Нельзя потерять');
  await launch.click();
  await page.getByRole('button',{name:'Открыть заполненный счёт'}).click();
  await replace.getByRole('button',{name:'Загрузить счёт от ассистента'}).click();
  await expect(page.locator('#client-value')).toContainText('Маяк Маркет');
  await expect(page.locator('#qty-0')).toHaveValue('2');
  await expect(page.locator('#price-1')).toHaveValue('2000');
  await expect(page.locator('#total')).toHaveText('3 000,00 ₽');
  expect(await (await page.request.get('/api/history')).json()).toEqual([]);
  const actual=page.waitForEvent('download');
  await page.getByRole('button',{name:'Сохранить и скачать PDF'}).click();
  expect(await (await actual).failure()).toBeNull();
  const history=await (await page.request.get('/api/history')).json();
  expect(history).toHaveLength(1);
  expect(String(history[0].total)).toBe('300000');
  await page.locator('#name-0').fill('Моя строка');
  await page.locator('#qty-0').fill('1');
  await page.locator('#price-0').fill('5');
  await ask('Добавь товары клиента 26 в счёт');
  await expect(page.locator('#name-0')).toHaveValue('Моя строка');
  await expect(page.locator('#name-1')).toHaveValue('Тестовая коробка');
  await expect(page.locator('#name-2')).toHaveValue('Тестовый пакет');
  await expect(page.locator('#qty-1')).toHaveValue('12');
  await expect(page.locator('#price-1')).toHaveValue('');
  await expect(page.getByRole('button',{name:'Сохранить и скачать PDF'})).toBeDisabled();
  expect(await (await page.request.get('/api/history')).json()).toHaveLength(1);
  const summaryPage=await page.context().newPage();
  await summaryPage.goto('/');
  await summaryPage.getByRole('button',{name:'ИИ-ассистент',exact:true}).click();
  const summary=summaryPage.getByRole('dialog',{name:'ИИ-ассистент'});
  await summary.getByRole('textbox',{name:'Ваш вопрос'}).fill('Данные клиента 26: товары и заборы');
  await summary.getByRole('button',{name:'Отправить вопрос',exact:true}).click();
  await expect(summary.getByText('SellersGroupAi',{exact:true})).toBeVisible();
  await expect(summary.getByText('Товары в каталоге: 3',{exact:true})).toBeVisible();
  await expect(summary.getByText('Заборы',{exact:true})).toBeVisible();
  await summary.getByRole('button',{name:'Добавить в счёт',exact:true}).click();
  await expect(summaryPage.locator('#name-0')).toHaveValue('Тестовая коробка');
  await expect(summaryPage.locator('#qty-0')).toHaveValue('12');
  await expect(summaryPage.locator('#name-1')).toHaveValue('Тестовый пакет');
  await expect(summaryPage.locator('#qty-1')).toHaveValue('35');
  await expect(summaryPage.locator('#price-1')).toHaveValue('');
  await expect(summaryPage.locator('#name-2')).toHaveCount(0);
  expect(await (await summaryPage.request.get('/api/history')).json()).toHaveLength(1);


});
