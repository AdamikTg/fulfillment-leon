const weekdays=['понедельник','вторник','среда','четверг','пятница','суббота','воскресенье'];
const wd=[/понедельник(?:а|у|ом|е)?/u,/вторник(?:а|у|ом|е)?/u,/сред(?:а|у|ы|е|ой)/u,/четверг(?:а|у|ом|е)?/u,/пятниц(?:а|у|ы|е|ей)/u,/суббот(?:а|у|ы|е|ой)/u,/воскресень(?:е|я|ю|ем)/u];
const months=['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
const gen=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
const pre=['январе','феврале','марте','апреле','мае','июне','июле','августе','сентябре','октябре','ноябре','декабре'];
const names=[months,gen,pre];
const byMonth=t=>names.findIndex(a=>a.includes(t))<0?-1:names.find(a=>a.includes(t)).indexOf(t);
const iso=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'});
const fmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'UTC',year:'numeric',month:'long',day:'numeric'});
const d=(y,m,n)=>new Date(Date.UTC(y,m,n));
const add=(date,n)=>d(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+n);
const day=date=>(date.getUTCDay()+6)%7;
const cap=s=>s[0].toUpperCase()+s.slice(1);
const monthPattern=new RegExp('(?:^|\\s)('+[...new Set(names.flat())].join('|')+')(?=\\s|$)','u');
const datePattern=new RegExp('(?:^|\\s)([0-9]{1,2})\\s+('+gen.join('|')+')(?:\\s+([0-9]{4}))?(?=\\s|$)','u');
function renderDate(date){return cap(weekdays[day(date)])+', '+fmt.format(date).replace(/\.$/u,'')+'.';}

export function calendarReply(question,now=new Date()){
  if(typeof question!=='string')return null;
  const t=question.toLocaleLowerCase('ru').replaceAll('ё','е').replace(/[,?!]+/gu,' ').replace(/\s+/gu,' ').replace(/\.$/u,'').trim();
  if(/погод|новост|клиент|счет|товар|склад|отгруз|приемк|забор|доставк|поставк|открыт|рабоч|график|праздник|код|программ/u.test(t.replace(/по счету/gu,'')))return null;
  const [y,m,n]=iso.format(now).split('-').map(Number), today=d(y,m-1,n);
  const localWeek=add(today,-day(today));
  const numeric=t.match(/(?:^|\s)([0-9]{1,2})[./]([0-9]{1,2})(?:[./]([0-9]{4}))?(?=\s|$)/u);
  const textual=t.match(datePattern);
  if((numeric||textual)&&/день недели|какой (?:это )?день|какого дня|когда|какого числа/u.test(t)){
    const mm=numeric?Number(numeric[2])-1:byMonth(textual[2]), dd=Number((numeric??textual)[1]), yy=Number((numeric??textual)[3]??y);
    const date=d(yy,mm,dd);
    if(yy<1900||yy>2200||date.getUTCMonth()!==mm||date.getUTCDate()!==dd)return 'Такой даты в календаре нет. Проверьте число и месяц.';
    return renderDate(date);
  }
  const name=t.match(monthPattern)?.[1];
  if(name){
    const mm=byMonth(name);
    const yy=Number(t.match(/(?:^|\s)(19\d{2}|20\d{2}|21\d{2}|2200)(?=\s|$)/u)?.[1]??y);
    const monthName=months[mm];
    if(/сколько\s+дней|количество дней/u.test(t))return 'В '+pre[mm]+' '+yy+' года '+d(yy,mm+1,0).getUTCDate()+' дней.';
    if(/какой.{0,12}по счету|номер месяца|какой.{0,12}месяц/u.test(t))return cap(monthName)+' — '+(mm+1)+'-й месяц года.';
    if(/когда|начин|заканч/u.test(t)||t===name){
      const target=yy===y&&mm<m-1&&!/\d{4}/u.test(t)?yy+1:yy;
      return cap(monthName)+' '+target+' года: с 1 по '+d(target,mm+1,0).getUTCDate()+' '+gen[mm]+'.';
    }
  }
  const tokens=t.split(' ');
  const weekday=wd.findIndex(re=>tokens.some(token=>re.test(token)&&token.match(re)?.[0]===token));
  if(weekday>=0&&/когда|число|числа|дат[ауе]|будет|был|прошл|следующ|ближайш|этой недел|этот/u.test(t)){
    let date;
    if(/на (?:этой|текущей) неделе/u.test(t))date=add(localWeek,weekday);
    else if(/на следующей неделе/u.test(t))date=add(localWeek,7+weekday);
    else if(/на прошлой неделе/u.test(t))date=add(localWeek,weekday-7);
    else if(/был|прошл|предыдущ/u.test(t))date=add(today,-((day(today)-weekday+7)%7||7));
    else date=add(today,(weekday-day(today)+7)%7||7);
    return renderDate(date);
  }
  if(/^(?:какая|какой|какое|какое сейчас|какое сегодня|какой сегодня|какой сейчас|какое сегодня)\s+(?:(?:сегодня|сейчас)\s+)?(?:дата|день(?: недели)?|число)(?:\s+(?:сегодня|сейчас))?$/u.test(t)||/^(?:сегодняшняя дата|сегодня какое число|сегодня какой день(?: недели)?|какая сегодня дата)$/u.test(t))return renderDate(today);
  if(/^како[ей]\s+(?:день(?: недели)?|число)\s+(?:будет\s+|было\s+)?(?:завтра|вчера|послезавтра|позавчера)$/u.test(t)){
    const offset=t.includes('послезавтра')?2:t.includes('позавчера')?-2:t.includes('завтра')?1:-1;return renderDate(add(today,offset));
  }
  const rel=t.match(/(?:^|\s)через\s+(\d{1,2}|одну|две|три|четыре|пять)?\s*недел(?:ю|и|ь)(?=\s|$)/u);
  if(rel&&/число|день|дат[ауе]|когда/u.test(t)){
    const w=({одну:1,две:2,три:3,четыре:4,пять:5})[rel[1]]??Number(rel[1]??1);
    if(w>0)return renderDate(add(today,7*w));
  }
  if(/сколько\s+дней\s+в\s+неделе/u.test(t))return 'В неделе 7 дней.';
  if(/выходн/u.test(t)&&/когда|какие|даты|числа|недел/u.test(t)){
    const monday=add(localWeek,/прошл/u.test(t)?-7:/следующ/u.test(t)?7:0);
    return 'Суббота — '+fmt.format(add(monday,5))+', воскресенье — '+fmt.format(add(monday,6))+'.';
  }
  if(/сколько\s+недель\s+в\s+год(?:у|е)/u.test(t))return 'В обычном году 52 недели и 1 день, в високосном — 52 недели и 2 дня.';

  if(/(?:какая|номер|какая по счету).{0,30}неделя(?:\s+года)?/u.test(t)||/номер недели/u.test(t)){
    const thursday=add(localWeek,3), year=thursday.getUTCFullYear();
    const jan4=d(year,0,4), first=add(jan4,-day(jan4));
    return 'Сейчас '+(Math.round((localWeek-first)/604800000)+1)+'-я неделя '+year+' года: с '+fmt.format(localWeek)+' по '+fmt.format(add(localWeek,6))+'.';
  }
  if(/(?:когда|с какого|по какое|числа|даты).{0,38}недел|(?:эта|прошлая|следующая) неделя/u.test(t)){
    const monday=add(localWeek,/прошл/u.test(t)?-7:/следующ/u.test(t)?7:0);
    return 'С '+fmt.format(monday)+' по '+fmt.format(add(monday,6))+'.';
  }
  return null;
}
