const svg=path=>'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
export const documentIcon=svg('<path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v5h4M9 12h6m-6 4h6"/>');
export const invoiceIcon=svg('<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 8h6m-6 4h6m-6 4h3"/>');
const downloadIcon=svg('<path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4"/>');
export function renderWaybill({id,name,meta='',title='',escape:e}){
  return '<div class="waybill-file"><span class="waybill-file-icon">'+documentIcon+'</span>'+
    '<div class="waybill-file-copy">'+(title?'<span class="waybill-file-label">'+e(title)+'</span>':'')+
    '<strong class="waybill-file-name">'+e(name)+'</strong>'+
    (meta?'<small>'+e(meta)+'</small>':'')+'</div>'+
    '<a class="btn waybill-file-download" href="/api/pickups/'+encodeURIComponent(id)+'/file" download>'+
    downloadIcon+'Скачать накладную</a></div>';
}
