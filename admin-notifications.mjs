const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const labels={booking:'New appointment',reschedule:'Appointment changed',cancellation:'Appointment cancelled',package:'Package purchased',gift_receipt:'Gift card purchased'}
const date=v=>new Date(v).toLocaleString('en-GB',{timeZone:'Europe/London',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
export function mountAdminNotifications(root,rpc,navigate){
 root.innerHTML=`<button type="button" class="btn-secondary rounded-lg px-3 py-2 text-sm" aria-expanded="false" aria-controls="notification-panel" id="notification-toggle" aria-label="Notifications"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 17h14l-2-4V9a5 5 0 0 0-10 0v4zm5 3h4"/></svg> <span id="notification-count" aria-live="polite"></span></button><section id="notification-panel" aria-label="Notifications" hidden><div class="notification-heading"><strong>Notifications</strong><button type="button" data-action="refresh">Refresh</button><button type="button" data-action="close" aria-label="Close notifications">×</button></div><div id="notification-items" aria-live="polite"></div><div class="notification-footer"><button type="button" data-action="read">Mark shown as read</button><button type="button" data-action="more">Show more</button></div></section>`
 const toggle=root.querySelector('#notification-toggle'),panel=root.querySelector('#notification-panel'),count=root.querySelector('#notification-count'),list=root.querySelector('#notification-items'),more=root.querySelector('[data-action="more"]'),read=root.querySelector('[data-action="read"]')
 let items=[],limit=50,alive=true,busy=false
 const show=open=>{panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open));if(!open)toggle.focus()}
 function render(){
  list.innerHTML=items.length?items.map(n=>`<article class="notification-item ${n.read_at?'':'notification-unread'}"><button type="button" data-open="${esc(n.id)}"><strong>${labels[n.kind] || 'Update'}</strong><span>${esc(n.person)}${n.person && n.title?' · ':''}${esc(n.title)}</span>${n.amount_pence!=null?`<span>£${(n.amount_pence/100).toFixed(2)}</span>`:''}${n.appointment_at?`<span>${n.old_starts_at?esc(date(n.old_starts_at))+' → ':''}${esc(date(n.appointment_at))}</span>`:''}<time datetime="${esc(n.created_at)}">${esc(date(n.created_at))}</time>${n.read_at?'':'<span class="notification-new">Unread</span>'}</button></article>`).join(''):'<p class="notification-empty">No notifications yet.</p>'
  more.hidden=items.length<limit||limit>=100; read.disabled=!items.some(n=>!n.read_at)
 }
 async function load(){
  if(!alive||busy)return;busy=true
  try{const data=await rpc('admin_notifications',{p_limit:limit,p_offset:0});if(!alive)return;items=data.items;count.textContent=data.unread?String(data.unread):'';toggle.setAttribute('aria-label',data.unread?`Notifications, ${data.unread} unread`:'Notifications');render()}
  catch{if(alive){count.textContent='!';list.innerHTML='<p class="notification-empty" role="alert">Notifications could not be loaded. Please refresh.</p>'}}
  finally{busy=false}
 }
 async function mark(ids){await rpc('admin_mark_notifications_read',{p_ids:ids});await load()}
 async function click(e){
  const button=e.target.closest('button');if(!button)return
  if(button===toggle){show(panel.hidden);if(!panel.hidden)await load();return}
  const action=button.dataset.action
  if(action==='close'){show(false);return}
  if(action==='refresh'){await load();return}
  if(action==='more'){limit=100;await load();return}
  try{
   if(action==='read')await mark(items.filter(n=>!n.read_at).map(n=>n.id))
   if(button.dataset.open){const item=items.find(n=>n.id===button.dataset.open);if(!item)return;await mark([item.id]);show(false);navigate(item.destination)}
  }catch{list.insertAdjacentHTML('afterbegin','<p role="alert" class="notification-empty">Could not mark notifications as read. Please try again.</p>')}
 }
 const outside=e=>{if(!root.contains(e.target)&&!panel.hidden)show(false)}
 const escape=e=>{if(e.key==='Escape'&&!panel.hidden)show(false)}
 const visible=()=>{if(!document.hidden)load()}
 root.addEventListener('click',click);document.addEventListener('click',outside);document.addEventListener('keydown',escape);document.addEventListener('visibilitychange',visible);window.addEventListener('focus',visible)
 const timer=setInterval(visible,60000);load()
 return ()=>{alive=false;clearInterval(timer);root.removeEventListener('click',click);document.removeEventListener('click',outside);document.removeEventListener('keydown',escape);document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',visible);root.innerHTML=''}
}
