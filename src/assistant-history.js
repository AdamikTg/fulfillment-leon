export const MAX_ASSISTANT_HISTORY = 20;
export const MAX_HISTORY_QUESTION = 240;
export const MAX_HISTORY_ANSWER = 340;

// Records from the warehouse stay in the rendered chat, not in the next
// model request. Preserve a brief event label instead of the returned rows.
const recordLabels = {
  stock:'Показал найденные позиции и остатки из каталога.',
  'stock-by-client':'Показал сводку по клиентам из каталога.',
  'client-numbers':'Показал внутренние номера клиентов.',
  pickup:'Показал записанный статус заявки на забор.',
  recall:'Напомнил предыдущий вопрос из этого чата.',
  'invoice-form':'Подготовил форму счёта в разделе «Новый документ».',
  'invoice-items':'Подобрал позиции каталога для добавления в счёт.',
  'client-overview':'Показал сводку клиента по каталогу и заявкам.',
};

export function recentAssistantTurns(turns) {
  return turns.filter(turn=>turn.result).slice(-MAX_ASSISTANT_HISTORY).map(({question,result})=>{
    const outcome=Object.hasOwn(recordLabels,result.kind) ? recordLabels[result.kind] :
      result.message || (result.articles??[]).map(article=>article.text).join(' ');
    return {
      question:question.slice(0,MAX_HISTORY_QUESTION),
      answer:String(outcome??'').slice(0,MAX_HISTORY_ANSWER),
    };
  });
}
