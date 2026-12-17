import { pickupQuantity,pickupStatuses } from './pickup-fields.mjs';

const date=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});
const oldStages={planned:'План забора',pickup:'Забрали',receipt:'Приняли на склад',work:'Работы выполнены',shipment:'Отгрузили'};

export function describeHistory(entry) {
  const historical=entry.source==='chat', evidence=entry.evidence;
  return {
    date:date.format(new Date(entry.date)),
    heading:(entry.number==null?'Заявка не выбрана':'№'+entry.number)+' · '+(historical?oldStages[evidence.kind]:pickupStatuses[entry.stage]),
    details:[evidence?.name||evidence?.description,entry.quantity!=null?pickupQuantity(entry.quantity)+' '+entry.unit:'',
      entry.comment,evidence?.excerpt?'«'+evidence.excerpt+'»':''].filter(Boolean).join(' · '),
    source:historical?(entry.number==null?'Telegram · На проверке':'Из старой переписки'):'Подтверждено в системе',
    link:evidence?.link,
  };
}
