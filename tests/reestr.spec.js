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

async function navigate(page,label) {
  const menu=page.getByRole('button',{name:'Открыть меню'});
  if(await menu.isVisible()) await menu.click();
  await page.getByRole('navigation',{name:'Разделы'}).getByRole('link',{name:label,exact:true}).click();
  await expect(page.getByRole('heading',{name:label,exact:true})).toBeVisible();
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

  await navigate(page,'Реквизиты ИП');
  await page.getByLabel('Наименование ИП').fill('ИП Новый Исполнитель');
  await page.getByRole('button',{name:'Сохранить реквизиты'}).click();
  await expect(page.locator('#notice')).toContainText('Реквизиты сохранены.');
  await navigate(page,'История');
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

  await navigate(page,'Новый документ');
  await paste(page);
  await page.locator('#clientId').click();
  await page.getByRole('button',{name:'Добавить клиента'}).click();
  await page.locator('#client-name').fill('ООО «Демо Север»');
  await page.locator('#client-inn').fill('2222');
  await page.getByRole('button',{name:'Сохранить клиента'}).click();
  await expect(page.getByText('Введите 10 или 12 цифр ИНН.',{exact:true})).toBeVisible();
  await expect(page.locator('#client-inn')).toBeFocused();
  await expect(page.getByRole('button',{name:'Сохранить клиента'})).toBeEnabled();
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
        rail:box('.topbar').width, viewport:document.documentElement.clientWidth, scroll:document.documentElement.scrollWidth,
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
    await navigate(page,'История');
    await expect(page.getByRole('heading',{name:'История',exact:true})).toBeVisible();
    const historyLayout=await page.evaluate(()=>({
      rail:document.querySelector('.topbar').getBoundingClientRect().width, viewport:document.documentElement.clientWidth,
      scroll:document.documentElement.scrollWidth, scales:[innerWidth,visualViewport.scale],
      header:document.querySelector('h1').getBoundingClientRect().top,
    }));
    expect(historyLayout).toEqual({
      rail:editorLayout.rail,viewport:editorLayout.viewport,scroll:editorLayout.scroll,
      scales:editorLayout.scales,header:editorLayout.header,
    });
    await navigate(page,'Новый документ');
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

test('вставка понимает три разделителя, десятичные запятые и 356 строк',async ({page})=>{
  await login(page);
  for(const [text,expectedName,expectedTotal] of [
    ['\nНаименование\tКоличество\tЕд. изм.\tЦена\n  Упаковка  \t 2 \t шт. \t 45,50\n\n', 'Упаковка', '91,00 ₽'],
    ['Перевозка\t3\tшт.\t10,50', 'Перевозка', '31,50 ₽'],
    ['Наименование;Количество;Ед. изм.;Цена\r\n"Упаковка; большая";2;шт.;45,50', 'Упаковка; большая', '91,00 ₽'],
    ['\n  Хранение;   2 ; шт. ; 10,50 \n\n', 'Хранение', '21,00 ₽'],
    ['Наименование,Количество,Ед. изм.,"Цена, ₽"\n"Пакет, большой",2,шт.,"45,50"', 'Пакет, большой', '91,00 ₽'],
    ['Фасовка,2,50,шт.,45,50', 'Фасовка', '113,75 ₽'],
  ]) {
    await paste(page,text);
    await expect(page.locator('#name-0')).toHaveValue(new RegExp('^ *'+expectedName+' *$'));
    await expect(page.locator('#row-count')).toHaveText('Позиций к расчёту: 1');
    await expect(page.locator('#total')).toHaveText(expectedTotal);
    await page.reload();
    await expect(page.getByRole('heading',{name:'Новый документ'})).toBeVisible();
  }
  const fixture=process.env.REESTR_PASTE_FIXTURE;
  const rows=fixture
    ? await readFile(fixture,'utf8')
    : 'Наименование;Количество;Ед. изм.;Цена\n'+Array.from({length:356},(_,index)=>'Кириллическая позиция '+(index+1)+';2;шт.;45,50').join('\n');
  await paste(page,rows);
  await expect(page.locator('#positions tr')).toHaveCount(356);
  await expect(page.locator('#row-count')).toHaveText('Позиций к расчёту: 356');
  await expect(page.locator('#total')).toHaveText(fixture?'290 607,00 ₽':'32 396,00 ₽');
  await chooseClient(page);
  await preview(page);
});

test('прямая ссылка, ручной каталог, единица по умолчанию и итог при прокрутке',async ({page},testInfo)=>{
  test.slow();
  await page.goto('/#catalog');
  await page.getByLabel('Пароль',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page).toHaveURL(/#catalog$/);
  await expect(page.getByRole('heading',{name:'Каталог товаров'})).toBeVisible();
  await page.getByRole('link',{name:'К содержанию'}).press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page).toHaveURL(/#catalog$/);
  await navigate(page,'Новый документ');
  await page.getByRole('button',{name:'Выбрать из каталога'}).click();
  await page.getByRole('link',{name:'Перейти в каталог и загрузить товары'}).click();
  await expect(page).toHaveURL(/#catalog$/);
  const add=page.getByRole('button',{name:'Добавить товар',exact:true});
  const dialog=page.getByRole('dialog',{name:'Добавить товар'});
  await add.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await add.click();
  await page.getByRole('button',{name:'Закрыть окно'}).click();
  await expect(dialog).toBeHidden();
  await add.click();
  await page.mouse.click(6,6);
  await expect(dialog).toBeHidden();
  await add.click();
  await dialog.getByLabel('Название',{exact:true}).fill('Шуруповёрт Бош');
  await dialog.getByLabel('Артикул',{exact:true}).fill('B-001');
  await page.getByRole('button',{name:'Сохранить товар'}).click();
  await expect(page.getByRole('cell',{name:'Шуруповёрт Bosch',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Изменить Шуруповёрт Bosch'}).click();
  await page.getByLabel('Артикул',{exact:true}).fill('B-002');
  await page.getByRole('button',{name:'Сохранить товар'}).click();
  await expect(page.getByRole('cell',{name:'B-002'})).toBeVisible();
  await navigate(page,'Новый документ');
  await page.getByRole('button',{name:'Выбрать из каталога'}).click();
  await expect(page.getByRole('checkbox',{name:/B-002/})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#name-0').fill('Работа');
  await page.locator('#qty-0').fill('2');
  await page.locator('#price-0').fill('1500');
  await expect(page.locator('#unit-0')).toHaveValue('шт.');
  await expect(page.locator('#total')).toHaveText(/3\s000,00 ₽/);
  await page.locator('#unit-0').fill('');
  await expect(page.locator('#unit-0-error')).toHaveText('Укажите единицу');
  await page.locator('#unit-0').fill('шт.');
  await page.getByRole('button',{name:'Добавить строку'}).click();
  await expect(page.locator('#unit-3')).toHaveValue('шт.');
  for(const [width,height] of [[1440,900],[1024,768],[800,900],[768,1024],[540,720],[390,844],[320,640]]) {
    await page.setViewportSize({width,height});
    await expect(page.locator('#issue')).toBeInViewport();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.locator('#price-3').scrollIntoViewIfNeeded();
    await expect(page.locator('#preview')).toBeInViewport();
    await expect(page.locator('#issue')).toBeInViewport();
    const toggle=page.getByRole('button',{name:'Открыть меню'});
    if(width>=1024) {
      await expect(toggle).toBeHidden();
      await expect(page.locator('.desktop-nav a:visible')).toHaveCount(9);
      await expect(page.locator('.desktop-nav [aria-current="page"]')).toHaveText('Новый документ');
    } else await expect(toggle).toBeVisible();
    await page.screenshot({path:testInfo.outputPath('editor-'+width+'.png')});
  }
  for(let index=0;index<12;index++) await page.getByRole('button',{name:'Добавить строку'}).click();
  for(const [width,height] of [[1440,900],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.locator('#price-15').scrollIntoViewIfNeeded();
    await expect(page.locator('#preview')).toBeInViewport();
    await expect(page.locator('#issue')).toBeInViewport();
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.getByRole('button',{name:'Открыть меню'}).click();
  await expect(page.locator('#navigation')).toHaveCSS('animation-name','none');
  await page.keyboard.press('Escape');
  await navigate(page,'Реквизиты ИП');
  const kpp=page.getByLabel('КПП (только для ООО, необязательно)');
  await kpp.fill('');
  await page.getByRole('button',{name:'Сохранить реквизиты'}).click();
  await expect(page.locator('#notice')).toHaveText('Реквизиты сохранены.');
  await navigate(page,'Каталог товаров');
  await page.getByRole('button',{name:'Удалить Шуруповёрт Bosch'}).click();
  await page.getByRole('button',{name:'Удалить товар',exact:true}).click();
  await expect(page.getByText('Каталог пуст. Добавьте товар или загрузите Excel.')).toBeVisible();
});

test('общий каталог Excel и боковое меню',async ({page},testInfo)=>{
  test.slow();
  const {utils,write}=await import('xlsx');
  function excel(rows) {
    const workbook=utils.book_new();
    utils.book_append_sheet(workbook,utils.aoa_to_sheet([['Приёмка','Дата'],['Поставка','2026-12-11']]),'Сводка');
    utils.book_append_sheet(workbook,utils.aoa_to_sheet(rows),'Обезличенный каталог');
    return {name:'catalog.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:write(workbook,{bookType:'xlsx',type:'buffer'})};
  }
  await login(page);
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    const toggle=page.getByRole('button',{name:'Открыть меню'});
    if(width>=1024) {
      await expect(toggle).toBeHidden();
      await expect(page.locator('.desktop-nav a:visible')).toHaveCount(9);
      continue;
    }
    await expect(toggle).toBeVisible();
    await toggle.click();
    const menu=page.getByRole('dialog',{name:'Разделы'});
    await expect(menu).toBeVisible();
    await expect.poll(async()=>Math.round((await menu.boundingBox()).x)).toBe(0);
    await expect(menu.getByRole('link',{name:'Новый документ'})).toHaveAttribute('aria-current','page');
    await expect(menu.getByRole('link',{name:'Новый документ'})).toHaveCSS('background-color','rgb(247, 233, 225)');
    await expect(menu.getByRole('link',{name:'Новый документ'})).toHaveCSS('border-left-width','0px');
    const bars=page.locator('#open-menu svg rect');
    await expect(bars).toHaveCount(3);
    expect(await bars.evaluateAll(lines=>lines.map(line=>['x','width','height','rx'].map(attr=>line.getAttribute(attr))))).toEqual(
      Array.from({length:3},()=>['2','16','1.5','.75']),
    );
    await expect(menu.getByRole('button',{name:'Сменить пароль'})).toHaveCount(0);
    await expect(menu.getByRole('button',{name:'Выйти'}).locator('svg')).toHaveCSS('color','rgb(169, 37, 34)');
    await menu.getByRole('button',{name:'Закрыть меню'}).click();
    await expect(menu).toBeHidden();
    await toggle.click();
    await page.screenshot({path:testInfo.outputPath('drawer-'+width+'.png')});
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await toggle.click();
    await page.mouse.click(width-10,100);
    await expect(menu).toBeHidden();
    for(const label of ['История','Клиенты','Реквизиты ИП','Каталог товаров','Новый документ']) {
      await navigate(page,label);
      await expect(menu).toBeHidden();
    }
    await navigate(page,'Каталог товаров');
    await page.getByRole('link',{name:'Фулфилмент',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Новый документ',exact:true})).toBeVisible();
    await expect(page).toHaveURL(/#new$/);
  }

  await navigate(page,'Каталог товаров');
  await page.getByRole('button',{name:'Загрузить Excel / Google Таблицы',exact:true}).click();
  const file=page.getByLabel('Файл Excel');
  const replace=page.getByRole('button',{name:'Заменить каталог'});
  const header=['Описание позиции','Артикул','Ед. изм.','Приёмка','Остаток'];
  await file.setInputFiles(excel([header,['','ERR','шт.',43,90]]));
  await expect(page.locator('#catalog-import-issues')).toContainText('Строка 2: укажите название товара');
  await expect(page.locator('#catalog-col-0')).toHaveCount(0);
  const rows=Array.from({length:1004},(_,i)=>{
    const code=String(i+1).padStart(3,'0');
    if(i===2) return ['Шуруповёрт Бош','0003','шт.',77,999];
    if(i===3) return ['Шуруповёрт деволт','','шт.',77,999];
    return ['Товар '+code,'SKU-'+code,'шт.',77,999];
  });
  const fixture=excel([['Товары'],...Array.from({length:24},()=>[]),header,...rows]);
  await file.setInputFiles(fixture);
  await expect(file).toBeHidden();
  await expect(page.locator('#view tbody tr')).toHaveCount(1004);
  const saved=await (await page.request.get('/api/catalog')).json();
  expect(saved.products[0]).toEqual({name:'Товар 001',sku:'SKU-001',unit:'',extra:[]});
  expect(saved.products[2]).toEqual({name:'Шуруповёрт Bosch',sku:'0003',unit:'',extra:[]});
  expect(saved.products[3]).toEqual({name:'Шуруповёрт DeWalt',sku:'',unit:'',extra:[]});
  for(const options of [{version:saved.version,confirmReplace:false},{version:crypto.randomUUID(),confirmReplace:true}]) {
    const rejected=await page.request.put('/api/catalog',{data:{...options,products:saved.products.slice(0,1)}});
    expect(rejected.status()).toBe(409);
  }
  await page.getByRole('button',{name:'Загрузить Excel / Google Таблицы',exact:true}).click();
  await file.setInputFiles(fixture);
  await expect(page.locator('#catalog-import-status')).toContainText('Найдено товаров: 1004');
  await expect(page.locator('#catalog-import-preview')).toContainText('Шуруповёрт Bosch');
  await expect(replace).toBeEnabled();
  await page.screenshot({path:testInfo.outputPath('catalog-preview-390.png')});
  await page.getByRole('button',{name:'Закрыть окно'}).click();
  expect((await (await page.request.get('/api/catalog')).json()).version).toBe(saved.version);

  await navigate(page,'Новый документ');
  await chooseClient(page);
  await paste(page,'Упаковка\t2\tшт.\t15');
  const picker=page.getByRole('button',{name:'Выбрать из каталога'});
  await picker.click();
  const search=page.getByLabel('Поиск товара');
  for(const [query,code] of [['Товар 001','001'],['SKU-056','056'],['Товар 1004','1004']]) {
    await search.fill(query);
    await page.getByRole('checkbox',{name:new RegExp('Товар '+code)}).check();
  }
  await search.fill('SKU-001');
  await expect(page.getByRole('checkbox',{name:/Товар 001/})).toBeChecked();
  await page.getByRole('button',{name:'Добавить выбранные (3)'}).click();
  await expect(page.locator('#name-0')).toHaveValue('Упаковка');
  await expect(page.locator('#name-1')).toHaveValue('Товар 001');
  await expect(page.locator('#name-2')).toHaveValue('Товар 056');
  await expect(page.locator('#name-3')).toHaveValue('Товар 1004');
  for(let index=1;index<=3;index++) {
    await expect(page.locator('#qty-'+index)).toHaveValue('');
    await expect(page.locator('#price-'+index)).toHaveValue('');
    await expect(page.locator('#unit-'+index)).toHaveValue('шт.');
    await page.locator('#qty-'+index).fill(String(index));
    await page.locator('#price-'+index).fill(String(index*10));
  }
  await expect(page.locator('#total')).toHaveText('170,00 ₽');
  await picker.click();
  await search.fill('SKU-101');
  await page.getByRole('checkbox',{name:/Товар 101/}).check();
  await page.getByRole('button',{name:'Добавить выбранные (1)'}).click();
  await expect(page.locator('#unit-4')).toHaveValue('шт.');
  await page.locator('#qty-4').fill('1');
  await page.locator('#price-4').fill('12,50');
  await expect(page.locator('#positions tr')).toHaveCount(5);
  await expect(page.locator('#total')).toHaveText('182,50 ₽');
  await preview(page);
  await page.request.post('/api/clients',{data:{name:'Другой тестовый клиент',inn:'0000000015',kpp:'',code:'',address:''}});
  await page.reload();
  await expect(page.getByRole('heading',{name:'Новый документ'})).toBeVisible();
  await chooseClient(page,'Другой тестовый клиент');
  await picker.click();
  await search.fill('SKU-356');
  await expect(page.getByRole('checkbox',{name:/Товар 356/})).toBeVisible();
  const shared=await (await page.request.get('/api/catalog')).json();
  expect(shared.products).toHaveLength(1004);
});

test('выход из бокового меню завершает сеанс',async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await login(page);
  await page.getByRole('button',{name:'Открыть меню'}).click();
  await page.getByRole('button',{name:'Выйти',exact:true}).click();
  await expect(page.getByRole('button',{name:'Войти',exact:true})).toBeVisible();
  expect((await page.request.get('/api/workspace')).status()).toBe(401);
});

test('удаление клиента из раздела и из черновика сохраняет выпущенный PDF',async ({page},testInfo)=>{
  await login(page);
  async function createClient(name,inn) {
    const response=await page.request.post('/api/clients',{data:{name,inn}});
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const first=await createClient('Тестовый клиент для истории','0000000021');
  const second=await createClient('Тестовый клиент для черновика','0000000022');
  await page.reload();
  await expect(page.getByRole('heading',{name:'Новый документ',exact:true})).toBeVisible();
  await navigate(page,'Клиенты');
  const actionRow=page.getByRole('row').filter({hasText:first.name});
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    const edge=await actionRow.locator('.client-row-actions').evaluate(actions=>{
      const viewport=actions.closest('.table-viewport').getBoundingClientRect();
      const edit=actions.firstElementChild.getBoundingClientRect();
      const remove=actions.lastElementChild.getBoundingClientRect();
      return {right:viewport.right-remove.right,gap:remove.left-edit.right};
    });
    expect(edge.right).toBeGreaterThanOrEqual(0);
    expect(edge.right).toBeLessThanOrEqual(8);
    expect(edge.gap).toBe(4);
    await expect(actionRow.getByRole('button',{name:'Удалить клиента '+first.name,exact:true})).toHaveText('Удалить');
  }
  await page.getByRole('button',{name:'Удалить клиента '+first.name,exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Удалить клиента?'})).toContainText(first.name);
  await page.getByRole('button',{name:'Отмена',exact:true}).click();
  await expect(page.getByText(first.name,{exact:true})).toBeVisible();

  await navigate(page,'Новый документ');
  await chooseClient(page,first.inn);
  await paste(page,'Упаковка\t2\tшт.\t45,50');
  const send=page.waitForRequest(request=>request.url().endsWith('/api/issue'));
  const published=await issue(page,testInfo.outputPath('client-before-delete.pdf'));
  const issuedDraft=(await send).postDataJSON();
  await navigate(page,'Клиенты');
  await page.getByRole('button',{name:'Удалить клиента '+first.name,exact:true}).click();
  await page.getByRole('button',{name:'Удалить',exact:true}).click();
  await expect(page.getByText(first.name,{exact:true})).toHaveCount(0);

  await navigate(page,'История');
  const previous=page.getByRole('row').filter({hasText:first.name});
  const path=await previous.getByRole('link',{name:'Скачать'}).getAttribute('href');
  expect((await (await page.request.get(path)).body()).equals(published)).toBeTruthy();
  const retry=await page.request.post('/api/issue',{data:issuedDraft});
  expect(retry.status()).toBe(200);
  expect((await retry.body()).equals(published)).toBeTruthy();
  const rejected=await page.request.post('/api/issue',{data:{...issuedDraft,requestKey:crypto.randomUUID()}});
  expect(rejected.status()).toBe(422);

  await navigate(page,'Новый документ');
  await page.setViewportSize({width:390,height:844});
  await chooseClient(page,second.inn);
  await paste(page,'Доставка\t2\tшт.\t50');
  await page.locator('#clientId').click();
  const search=page.getByLabel('Название, внутренний номер или ИНН');
  await search.fill(first.inn);
  await expect(page.getByText('Клиент не найден.')).toBeVisible();
  await search.fill(second.inn);
  await page.getByRole('button',{name:'Удалить клиента '+second.name,exact:true}).click();
  await page.getByRole('button',{name:'Удалить',exact:true}).click();
  await expect(page.getByText('Клиент не найден.')).toBeVisible();
  await page.getByRole('button',{name:'Закрыть окно'}).click();
  await expect(page.locator('#client-value')).toHaveText('Выбрать клиента');
  await expect(page.locator('#name-0')).toHaveValue('Доставка');
  await expect(page.locator('#total')).toHaveText('100,00 ₽');
  await navigate(page,'Клиенты');
  await expect(page.getByText(second.name,{exact:true})).toHaveCount(0);
  const staleEdit=await page.request.post('/api/clients',{data:{id:second.id,name:second.name,inn:second.inn}});
  expect(staleEdit.status()).toBe(404);

  await page.reload();
  await expect(page.getByRole('heading',{name:'Клиенты',exact:true})).toBeVisible();
  await expect(page.getByText(first.name,{exact:true})).toHaveCount(0);
  await expect(page.getByText(second.name,{exact:true})).toHaveCount(0);
});


test('забор в мобильном меню и карточка подтверждения', async ({page}) => {
  const request = {
    id:'087fed28-85f8-41cf-b8bc-aa2d74988a67',number:'43',submitted:'2026-12-17T09:00:00Z',
    client_name:'Тестовый клиент',address:'Тестовый адрес',phone:'+7 000 000-00-00',file_name:'Накладная.pdf',
    collected:null,delivery:null,
  };
  await page.route(/\/api\/pickups(?:\/|$)/, async route => {
    const path = new URL(route.request().url()).pathname;
    if(path.endsWith('/collect')) {
      const body=route.request().postDataJSON();
      expect(body).toEqual({quantity:'2,5',unit:'коробок'});
      Object.assign(request,{collected:'2026-12-17T09:30:00Z',quantity:'2.500000',unit:'коробок',delivery:'failed'});
    }
    await route.fulfill({json:path==='/api/pickups'?[request]:request});
  });
  await page.setViewportSize({width:390,height:844});
  await login(page);
  const trigger=page.getByRole('button',{name:'Открыть меню'});
  await trigger.click();
  const menu=page.locator('#navigation');
  const current=menu.locator('a[aria-current="page"]');
  await expect(menu.locator('nav a')).toHaveText(['Новый документ','Забор товара','История','Клиенты','Каталог товаров','Реквизиты ИП']);
  await expect(current).toHaveText('Новый документ');
  await expect(current).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await expect(current).toHaveCSS('border-left-color','rgb(181, 67, 31)');
  await expect(menu.locator('a[href="#pickup"]')).toHaveCSS('border-left-color','rgba(0, 0, 0, 0)');
  await menu.getByRole('link',{name:'Забор товара'}).click();
  await expect(page.getByRole('heading',{name:'Забор товара'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(current).toHaveText('Забор товара');
  await expect(current).toHaveCSS('outline-style','solid');
  await expect(menu.locator('a[href="#new"]')).toHaveCSS('border-left-color','rgba(0, 0, 0, 0)');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'№43'}).click();
  const detail=page.getByRole('dialog',{name:'Заявка №43'});
  await expect(detail.getByText('+7 000 000-00-00')).toBeVisible();
  const progress=detail.getByRole('list',{name:'Стадии заявки'});
  await expect(progress.getByRole('listitem')).toHaveCount(4);
  await expect(progress.locator('[aria-current="step"]')).toContainText('Принята');
  await expect(detail.getByRole('link',{name:'Скачать накладную'})).toHaveAttribute('href','/api/pickups/'+request.id+'/file');
  await detail.getByRole('button',{name:'Подтвердить забор'}).click();
  await detail.getByLabel('Фактическое количество').fill('2,5');
  await detail.getByLabel('Единица измерения').fill('коробок');
  await detail.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(detail.getByText('Уведомление не доставлено. Статус «Забрали» сохранён.')).toBeVisible();
  await expect(detail.getByRole('button',{name:'Принять на склад'})).toBeVisible();
  await expect(progress.locator('[aria-current="step"]')).toContainText('Забрали');
});
