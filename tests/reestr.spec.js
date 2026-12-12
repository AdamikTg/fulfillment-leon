import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
const sample='Наименование\tКоличество\tЕд. изм.\tЦена\nОбработка поставки\t300\tшт.\t45,00\nУпаковка товаров\t1 008\tшт.\t45,00';
const setup='test-setup-password';
const password='test-new-password-for-team';

async function login(page) {
  await page.goto('/');
  await page.getByLabel('Пароль',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Новый документ'})).toBeVisible();
}

async function chooseClient(page, search='0000000001') {
  await page.locator('#clientId').click();
  await page.getByLabel('Название, внутренний номер или ИНН').fill(search);
  await page.locator('.result').first().click();
}
async function paste(page,text=sample) {
  await page.getByRole('button',{name:'Вставить из таблицы'}).click();
  await page.locator('#paste-text').fill(text);
  await page.getByRole('button',{name:'Добавить позиции'}).click();
}
async function preview(page) {
  const request=page.waitForResponse(resp=>resp.url().endsWith('/api/preview'));
  await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();
  const response=await request;
  const dialog=page.getByRole('dialog',{name:'Предпросмотр PDF'});
  await expect(dialog).toBeVisible();
  if(page.viewportSize().width>=1440) {
    expect((await dialog.boundingBox()).width).toBeGreaterThan(1150);
    expect((await dialog.locator('iframe').boundingBox()).height).toBeGreaterThan(650);
  }
  expect(response.ok()).toBeTruthy();
  const preview=await response.body();
  await page.getByRole('button',{name:'Закрыть окно'}).click();
  return preview;
}
async function issue(page,file) {
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Сохранить и скачать PDF'}).click();
  const result=await download;
  await result.saveAs(file);
  await expect(page.locator('#notice')).toHaveText('Документ сохранён в истории.');
  await expect(page.locator('#total')).toHaveText('0,00 ₽');
  return await readFile(file);
}
test('счёт, акт, вёрстка, история, одновременный выпуск и границы доступа',async ({page,browser,baseURL},testInfo)=>{
  await page.goto('/');
  await page.getByLabel('Пароль',{exact:true}).fill(setup);
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Смените временный пароль'})).toBeVisible();
  expect((await page.request.get('/api/workspace')).status()).toBe(403);
  await page.getByLabel('Временный пароль').fill(setup);
  await page.getByLabel('Новый пароль').fill(password);
  await page.getByRole('button',{name:'Сменить пароль',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Новый документ'})).toBeVisible();
  await chooseClient(page);
  await page.locator('#number').fill('0075');
  await page.locator('#date').fill('2026-12-11');
  await page.locator('#basis').fill('ФБС');
  await page.locator('#waybillNumber').fill('18');
  await paste(page,'Наименование\tКоличество\tЦена\nПакеты\t2\t45');
  await expect(page.locator('#paste-error')).toContainText('Ед. изм.');
  await page.getByRole('button',{name:'Закрыть окно'}).click();
  await paste(page);
  await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();
  await expect(page.locator('#waybillDate-error')).toHaveText('Укажите дату накладной.');
  await page.locator('#waybillDate').fill('2026-12-10');
  await page.locator('#price-1').fill('неверно');
  await expect(page.locator('#price-1-error')).toHaveText('Введите цену числом');
  await expect(page.locator('#preview')).toBeDisabled();
  await expect(page.locator('#issue')).toBeDisabled();
  await page.locator('#price-1').fill('45,00');
  await expect(page.locator('#total')).toHaveText('58 860,00 ₽');

  await page.setViewportSize({width:1440,height:900});
  await expect(page).toHaveTitle('Новый документ — Фулфилмент');
  await expect(page.locator('.brand')).toHaveText('Фулфилмент');
  await expect(page.locator('html')).toHaveCSS('font-family',/^"?Golos Text"?, Arial, sans-serif$/);
  const loaded=await page.evaluate(async ()=>(await document.fonts.load('400 14px "Golos Text"','Упаковка товаров, № 1 008 ₽')).length);
  expect(loaded).toBeGreaterThan(0);
  for(const width of [1440,1024,390]) {
    await page.setViewportSize({width,height:900});
    const second=await page.locator('#name-1').boundingBox();
    expect(second.y+second.height).toBeLessThan(width===390?900:800);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const labelsFit=await page.locator('.segmented').evaluate(group=>{
      const frame=group.getBoundingClientRect();
      return Array.from(group.querySelectorAll('span')).every(label=>{
        const text=label.getBoundingClientRect();
        return text.top>=frame.top && text.bottom<=frame.bottom;
      });
    });
    expect(labelsFit).toBeTruthy();
    for(const id of ['#clientId','#number','#paste','#import-file','#issue']) {
      const area=await page.locator(id).boundingBox();
      expect(area.x+area.width).toBeLessThanOrEqual(width+1);
    }
    await page.screenshot({path:testInfo.outputPath('workspace-'+width+'.png')});
  }
  const touch=await browser.newContext({
    isMobile:true,hasTouch:true,viewport:{width:390,height:844},
    storageState:await page.context().storageState(),
  });
  const mobile=await touch.newPage();
  await mobile.goto(baseURL+'/');
  const add=mobile.getByRole('button',{name:'Добавить строку'});
  const pressStyles=node=>{
    const css=getComputedStyle(node);
    return {duration:css.transitionDuration,shadow:css.boxShadow,background:css.backgroundColor,
      tapHighlight:css.webkitTapHighlightColor,transform:css.transform};
  };
  await expect(add).toBeVisible();
  expect(await mobile.evaluate(()=>matchMedia('(hover: none)').matches)).toBeTruthy();
  const idle=await add.evaluate(pressStyles);
  expect(idle.duration).toBe('0s');
  expect(idle.tapHighlight).toBe('rgba(0, 0, 0, 0)');
  await add.tap();
  await expect(mobile.locator('.positions tbody tr')).toHaveCount(4);
  expect(await add.evaluate(pressStyles)).toEqual(idle);
  await mobile.locator('#paste').focus();
  await mobile.keyboard.press('Tab');
  await expect(add).toBeFocused();
  expect(await add.evaluate(node=>getComputedStyle(node).outlineStyle)).toBe('solid');
  await touch.close();

  await page.setViewportSize({width:1440,height:900});
  const billPreview=await preview(page);
  const billPath=testInfo.outputPath('invoice.pdf');
  const bill=await issue(page,billPath);
  expect(bill.equals(billPreview)).toBeTruthy();
  const billText=execFileSync('pdftotext',['-layout',billPath,'-'],{encoding:'utf8'});
  expect(billText).toContain('Счёт на оплату № 0075 от 11.12.2026');
  expect(billText).toContain('ФБС. Накладная № 18 от 10.12.2026');
  expect(billText).toContain('58 860,00');
  expect(billText).toContain('Пятьдесят восемь тысяч восемьсот шестьдесят рублей');
  expect(billText).toContain('Без налога (НДС)');
  expect(execFileSync('pdffonts',[billPath],{encoding:'utf8'})).toMatch(/yes\s+(?:yes|no)\s+yes/);

  await chooseClient(page);
  await page.locator('#number').fill('75');
  await paste(page);
  await page.getByRole('button',{name:'Сохранить и скачать PDF'}).click();
  await expect(page.locator('#number-error')).toContainText('номер уже занят');
  await page.getByRole('radio',{name:'Акт выполненных работ'}).check();
  await expect(page.locator('#waybillNumber')).toHaveCount(0);
  await page.locator('#number').fill('0075');
  const actPreview=await preview(page);
  const actPath=testInfo.outputPath('act.pdf');
  expect((await issue(page,actPath)).equals(actPreview)).toBeTruthy();
  const actText=execFileSync('pdftotext',['-layout',actPath,'-'],{encoding:'utf8'});
  expect(actText).toContain('Акт выполненных работ № 0075');
  expect(actText).toMatch(/_{8,}/);

  await page.getByRole('link',{name:'Реквизиты ИП'}).click();
  await page.getByLabel('Наименование ИП').fill('ИП Новый Исполнитель');
  await page.getByRole('button',{name:'Сохранить реквизиты'}).click();
  await expect(page.locator('#notice')).toContainText('Реквизиты сохранены.');
  await page.getByRole('link',{name:'История'}).click();
  await page.getByLabel('Поиск документа').fill('0075');
  const invoiceRow=page.locator('tbody tr').filter({has:page.getByText('Счёт',{exact:true})});
  const pdfUrl=await invoiceRow.getByRole('link',{name:'Скачать'}).getAttribute('href');
  const oldDownload=page.waitForEvent('download');
  await invoiceRow.getByRole('link',{name:'Скачать'}).click();
  expect((await readFile(await (await oldDownload).path())).equals(bill)).toBeTruthy();

  const other=await browser.newPage();
  await other.goto(baseURL+'/');
  expect((await other.request.get(baseURL+pdfUrl)).status()).toBe(401);
  expect((await other.request.get('/api/history')).status()).toBe(401);
  expect((await other.request.get('/api/workspace')).status()).toBe(401);
  await login(other);
  const shared=await (await other.request.get('/api/workspace')).json();
  expect(shared.org.name).toBe('ИП Новый Исполнитель');
  const id=shared.clients[0].id;
  const rows=Array.from({length:110},(_,i)=>({name:'Длинная позиция '+(i+1)+' с кириллицей и отдельной строкой',qty:'0,5',unit:'шт.',price:'0,01'}));
  const data={type:'act',number:'0042',date:'2026-12-11',clientId:id,rows};
  const competing=await Promise.all([page.request,other.request].map(request=>request.post('/api/issue',{
    data:{...data,requestKey:crypto.randomUUID()},
  })));
  expect(competing.map(response=>response.status()).sort()).toEqual([200,409]);
  const long=competing.find(response=>response.ok());
  const longPath=testInfo.outputPath('long-act.pdf');
  await (await import('node:fs/promises')).writeFile(longPath,await long.body());
  const longText=execFileSync('pdftotext',['-layout',longPath,'-'],{encoding:'utf8'});
  expect(longText.match(/Наименование услуги/g).length).toBeGreaterThan(1);
  expect(longText).toContain('Длинная позиция 110');
  expect(longText).toContain('1,10');
  expect(longText.trimEnd()).toMatch(/\d+\s*\/\s*\d+$/);

  await page.getByRole('link',{name:'Новый документ'}).click();
  await paste(page);
  await page.locator('#clientId').click();
  await page.getByRole('button',{name:'Добавить клиента'}).click();
  await page.locator('#client-name').fill('ООО «Демо Север»');
  await page.locator('#client-inn').fill('0000000002');
  await page.getByRole('button',{name:'Сохранить клиента'}).click();
  await expect(page.locator('#client-value')).toHaveText('ООО «Демо Север»');
  await expect(page.locator('#total')).toHaveText('58 860,00 ₽');
  await other.close();
});

test('после пяти чужих адресов сброс временно закрывается с этого IP',async ({request})=>{
  for(let i=1;i<=5;i++) {
    const response=await request.post('/api/reset-request',{data:{email:'other@example.test'}});
    expect(response.status()).toBe(i===5?429:400);
  }
  expect((await request.post('/api/reset-request',{data:{email:'account@example.test'}})).status()).toBe(429);
});

test('импорт файлов добавляет позиции, а у даты есть только нативное поле',async ({page})=>{
  const {utils,write}=await import('xlsx');
  await login(page);
  await page.setViewportSize({width:390,height:844});
  const date=page.getByLabel('Дата',{exact:true});
  await date.fill('2026-12-11');
  await expect(date).toHaveValue('2026-12-11');
  const nativeOnly=await date.evaluate(input=>input.type==='date' && input.parentElement.childElementCount===1 &&
    input.parentElement.nextElementSibling.id==='date-error' && input.parentElement.nextElementSibling.hidden);
  expect(nativeOnly).toBeTruthy();
  for(const width of [320,390,430]) {
    await page.setViewportSize({width,height:844});
    const editorLayout=await page.evaluate(()=>{
      const box=selector=>document.querySelector(selector).getBoundingClientRect();
      return {
        rail:box('.rail').width, viewport:document.documentElement.clientWidth, scroll:document.documentElement.scrollWidth,
        scales:[innerWidth,visualViewport.scale], header:box('h1').top,
        heights:['#number','#date','.date-control','#waybillNumber','#waybillDate','#deadline','#clientId','#import-file'].map(id=>box(id).height),
        pairTops:[box('#number').top,box('.meta-fields .date-control').top,box('#waybillNumber').top,box('.invoice-fields .date-control').top],
        rightEdges:[box('.editor').right,box('.meta-fields .date-control').right,box('.invoice-fields .date-control').right],
      };
    });
    expect(editorLayout.scroll).toBe(editorLayout.viewport);
    expect(editorLayout.rail).toBe(width);
    expect(editorLayout.heights).toEqual([42,40,42,42,40,40,42,42]);
    expect(editorLayout.pairTops[0]).toBe(editorLayout.pairTops[1]);
    expect(editorLayout.pairTops[2]).toBe(editorLayout.pairTops[3]);
    expect(editorLayout.rightEdges[1]).toBeCloseTo(editorLayout.rightEdges[0]);
    expect(editorLayout.rightEdges[2]).toBeCloseTo(editorLayout.rightEdges[0]);
    await page.getByRole('link',{name:'История'}).click();
    await expect(page.getByRole('heading',{name:'История',exact:true})).toBeVisible();
    const historyLayout=await page.evaluate(()=>({
      rail:document.querySelector('.rail').getBoundingClientRect().width, viewport:document.documentElement.clientWidth,
      scroll:document.documentElement.scrollWidth, scales:[innerWidth,visualViewport.scale],
      header:document.querySelector('h1').getBoundingClientRect().top,
    }));
    expect(historyLayout).toEqual({
      rail:editorLayout.rail,viewport:editorLayout.viewport,scroll:editorLayout.scroll,
      scales:editorLayout.scales,header:editorLayout.header,
    });
    await page.getByRole('link',{name:'Новый документ'}).click();
    await expect(page.getByRole('heading',{name:'Новый документ',exact:true})).toBeVisible();
  }
  await page.setViewportSize({width:390,height:844});

  const example=utils.book_new();
  utils.book_append_sheet(example,utils.aoa_to_sheet([['Описание'],['Тестовый лист']]),'Описание');
  utils.book_append_sheet(example,utils.aoa_to_sheet([
    ['Цена за единицу, руб.','Артикул','Наименование','Единица измерения','Кол-во'],
    [45,'n-001','Картонные коробки','шт.',2],
    ['', 'n-002','Позиция без цены','шт.',1],
  ]),'Позиции');

  async function pick(name,buffer) {
    await page.getByRole('button',{name:'Импорт файла'}).click();
    await page.locator('#positions-file').setInputFiles({name,buffer,mimeType:'application/octet-stream'});
  }

  await pick('данные.xlsx',write(example,{type:'buffer',bookType:'xlsx'}));
  await expect(page.locator('#file-error')).toContainText('четыре столбца');
  await page.getByLabel('Лист',{exact:true}).selectOption('Позиции');
  await expect(page.locator('#file-status')).toContainText('Строк к добавлению: 2.');
  await page.getByRole('button',{name:'Добавить позиции'}).click();
  await expect(page.locator('#name-0')).toHaveValue('Картонные коробки');
  await expect(page.locator('#price-1-error')).toHaveText('Введите цену');
  await expect(page.locator('#preview')).toBeDisabled();
  await expect(page.locator('#issue')).toBeDisabled();
  await expect(page.locator('#total')).toHaveText('90,00 ₽');

  await pick('экспорт.csv',Buffer.from('Наименование;Количество;Ед. изм.;Цена\r\n"Упаковка; большая";"1 008";шт.;"45,00"'));
  await expect(page.locator('#file-status')).toContainText('Строк к добавлению: 1.');
  await page.getByRole('button',{name:'Добавить позиции'}).click();
  await expect(page.locator('#name-2')).toHaveValue('Упаковка; большая');
  await expect(page.locator('#total')).toHaveText('45 450,00 ₽');

  const single=utils.book_new();
  utils.book_append_sheet(single,utils.aoa_to_sheet([['Стеллаж','3','шт.','50,00']]),'Лист 1');
  for(const type of ['xls','ods']) {
    await pick('позиция.'+type,write(single,{type:'buffer',bookType:type}));
    await expect(page.locator('#file-status')).toContainText('Строк к добавлению: 1.');
    await page.getByRole('button',{name:'Добавить позиции'}).click();
  }
  await pick('позиция.tsv',Buffer.from('Плёнка\t2\tшт.\t10,00'));
  await page.getByRole('button',{name:'Добавить позиции'}).click();
  await expect(page.locator('#total')).toHaveText('45 770,00 ₽');
  await expect(page.locator('#name-2')).toHaveValue('Упаковка; большая');
  await expect(page.locator('#date')).toHaveValue('2026-12-11');
});

test('ошибки в позиции блокируют счёт и акт до исправления',async ({page},testInfo)=>{
  await login(page);
  await chooseClient(page);
  await paste(page,'Упаковка\t2\tшт.\t45,50\nДоставка\t3\tшт.\t100\nТретья позиция\t2\tшт.\tнечисло');
  const price=page.locator('#price-2');
  await expect(price).toBeFocused();
  await expect(price).toHaveValue('нечисло');
  await expect(price).toHaveAttribute('aria-invalid','true');
  await expect(page.locator('#price-2-error')).toHaveText('Введите цену числом');
  await expect(page.locator('#total')).toHaveText('391,00 ₽');
  await expect(page.locator('#row-count')).toHaveText('Позиций к расчёту: 2');
  const workspace=await (await page.request.get('/api/workspace')).json();
  for(const [type,label] of [['invoice','Счёт на оплату'],['act','Акт выполненных работ']]) {
    await page.getByRole('radio',{name:label}).check();
    await expect(page.locator('#preview')).toBeDisabled();
    await expect(page.locator('#issue')).toBeDisabled();
    for(const action of ['preview','issue']) {
      const validation=await page.request.post('/api/'+action,{data:{
        type,number:'777',date:'2026-12-11',clientId:workspace.clients[0].id,requestKey:crypto.randomUUID(),
        rows:[{name:'Третья позиция',qty:'2',unit:'шт.',price:'нечисло'}],
      }});
      expect(validation.status()).toBe(422);
      expect((await validation.json()).rows[0].price).toBe('Введите цену числом');
    }
  }
  await price.fill('10,50');
  await expect(page.locator('#price-2-error')).toBeHidden();
  await expect(page.locator('#total')).toHaveText('412,00 ₽');
  await page.locator('#add-row').click();
  await expect(page.locator('#name-3')).toHaveValue('');
  await expect(page.locator('#name-3-error')).toBeHidden();
  await page.locator('#name-3').fill('Неполная строка');
  await expect(page.locator('#qty-3-error')).toHaveText('Введите количество');
  await expect(page.locator('#price-3-error')).toHaveText('Введите цену');
  await expect(page.locator('#preview')).toBeDisabled();
  await page.locator('#name-3').clear();
  await expect(page.locator('#preview')).toBeEnabled();
  await expect(page.locator('#issue')).toBeEnabled();
  await preview(page);
  await issue(page,testInfo.outputPath('validated-act.pdf'));

  await paste(page,'Упаковка\t2\tшт.');
  await expect(page.locator('#name-0')).toHaveValue('Упаковка');
  await expect(page.locator('#price-0-error')).toHaveText('Введите цену');
  await expect(page.locator('#issue')).toBeDisabled();
});
