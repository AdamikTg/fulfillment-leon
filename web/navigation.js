import { assistantLauncher } from './assistant.js';

const shapes={
  close:'<path d="m4.7 4.7 8.6 8.6m0-8.6-8.6 8.6"/>',
  logout:'<path d="M8 3H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h4m-1-6h8m-3-3 3 3-3 3"/>',
  new:'<path d="M5 2.5h5.5L14 6v9.5H5zM10.5 2.5V6H14M7.5 10.5h4M9.5 8.5v4"/>',
  pickup:'<path d="M2 5h9v8H2zm9 3h2.8l2.2 2.3V13h-5M4.6 15a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm9 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z"/>',
  history:'<path d="M3 9a6 6 0 1 1 1.7 4.2M3 5.5V9h3.5M9 5.5V9l2.2 1.3"/>',
  clients:'<circle cx="7" cy="6" r="2.3"/><path d="M2.8 14.5v-1a3.1 3.1 0 0 1 3.1-3.1h2.2a3.1 3.1 0 0 1 3.1 3.1v1m.6-10.7a2.3 2.3 0 0 1 0 4.4m1 2.4a3 3 0 0 1 2.4 2.9v1"/>',
  catalog:'<path d="m3 5 6-2.7L15 5v8l-6 2.7L3 13zM3 5l6 2.7L15 5M9 7.7v8M6 3.7l6 2.7"/>',
  warehouse:'<path d="M2.5 15V7L9 3l6.5 4v8H2.5zm3 0V9h7v6M5.5 11h7M5.5 13h7"/>',
  movements:'<path d="M3 5.5h11m-3-3 3 3-3 3M15 12.5H4m3-3-3 3 3 3"/>',
  suppliers:'<path d="M3 15V4h12v11M2 15h14M5 7h3m2 0h3m-8 3h3m2 0h3m-5 5v-2h2v2"/>',
  org:'<path d="M4 15h10m-9 0V3h8v12M7 6h1m2 0h1M7 9h1m2 0h1m-2 6v-3h2v3"/>',
};
const icon=key=>'<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">'+shapes[key]+'</svg>';

const menuIcon='<svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor">'+
  [4.25,9.25,14.25].map(y=>'<rect x="2" y="'+y+'" width="16" height="1.5" rx=".75"/>').join('')+'</svg>';

export function navigationMarkup(brand,routes,current) {
  const links=withIcons=>Object.entries(routes).map(([id,label])=>
    '<a href="#'+id+'"'+(id===current?' aria-current="page"':'')+'>'+(withIcons?icon(id):'')+label+'</a>').join('');
  return '<header class="topbar"><button type="button" class="btn menu-toggle" id="open-menu" aria-label="Открыть меню" aria-haspopup="dialog" aria-controls="navigation" aria-expanded="false">'+
    menuIcon+'</button><a class="brand" href="#new">'+brand+'</a>'+assistantLauncher()+'<button type="button" class="btn flat desktop-logout" data-logout>Выйти</button></header>'+
    '<aside class="desktop-sidebar"><nav class="desktop-nav" aria-label="Разделы">'+links(true)+'</nav></aside>'+
    '<dialog class="navigation" id="navigation" aria-labelledby="nav-title"><div class="drawer">'+
    '<div class="drawer-head"><h2 id="nav-title">Разделы</h2><button class="btn flat menu-toggle" id="close-menu" type="button" aria-label="Закрыть меню">'+icon('close')+'</button></div>'+
    '<nav aria-label="Разделы">'+links(true)+
    '</nav><div class="drawer-actions"><button type="button" class="btn flat drawer-logout" data-logout>'+icon('logout')+'Выйти</button></div></div></dialog>';
}

export function bindNavigation(root) {
  const menu=root.querySelector('#navigation');
  const toggle=root.querySelector('#open-menu');
  toggle.onclick=()=>{
    menu.showModal();
    toggle.setAttribute('aria-expanded','true');
    menu.querySelector('[aria-current="page"]').focus();
  };
  root.querySelector('#close-menu').onclick=()=>menu.close();
  menu.addEventListener('close',()=>toggle.setAttribute('aria-expanded','false'));
  menu.addEventListener('click',event=>{
    if(event.target===menu || event.target.closest('nav a')) menu.close();
  });
  return menu;
}
