import {db,rpc,env} from './api.ts'
import {giftEmail} from './gift-email.ts'
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const date=(s:string)=>new Date(s).toLocaleDateString('en-GB',{timeZone:'Europe/London',weekday:'long',day:'numeric',month:'long',year:'numeric'})
const time=(s:string)=>new Date(s).toLocaleTimeString('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit'})
const money=(n:number)=>`£${(n/100).toFixed(2)}`
const first=async(path:string)=>(await db(path))[0]
const frame=(heading:string,content:string)=>`<!doctype html><html><body style="font-family:Arial,sans-serif;color:#2a2722;background:#faf8f4;padding:24px"><main style="max-width:560px;margin:auto"><h1 style="font-family:Georgia,serif">${esc(heading)}</h1>${content}<p>Ed Nicholls Acupuncture</p><p><a href="mailto:acu@ednicholls.com">acu@ednicholls.com</a></p></main></body></html>`
async function message(job:any) {
 let customer, heading, content, subject, html
 if(job.kind==='delivery_test') {
   heading='Booking system delivery test';subject=heading
   content='<p>This is the delivery test approved by Ed. It was sent through the booking system notification queue.</p><p>No appointment has been created and this email contains no patient information.</p>'
 } else if(job.kind==='gift_purchase') {
   const gift=await first(`gift_orders?id=eq.${job.reference_id}`)
   if(!gift) return null
   const purchase=await first(`pending_checkouts?id=eq.${gift.id}&select=expected_amount,status`)
   if(!purchase || purchase.status!=='completed') return null
   heading='Gift card purchased';subject=`Gift card purchased — ${gift.title}`
   content=`<p><strong>${esc(gift.title)}</strong> · ${money(purchase.expected_amount)}</p><p>Buyer: ${esc(gift.sender_name)} (${esc(gift.buyer_email)})</p><p>For ${esc(gift.recipient_name)}. Gift delivery: ${date(gift.delivery_at)} at ${time(gift.delivery_at)} (UK time).</p><p><a href="https://book.ednicholls.com/admin">Open the practitioner dashboard</a></p>`
 } else if(job.kind==='gift' || job.kind==='gift_receipt' || job.kind.startsWith('gift_resend_')) {
   const gift=await first(`gift_orders?id=eq.${job.reference_id}`)
   if(!gift || gift.status!=='paid') return null
   const receipt=job.kind==='gift_receipt'
   customer={email:receipt?gift.buyer_email:gift.recipient_email}
   heading=receipt?'Your gift is arranged':'A little time for you';subject=receipt?heading:`A gift from ${gift.sender_name}`
   content=`<p>For ${esc(gift.recipient_name)}, from ${esc(gift.sender_name)}.</p><p>${esc(gift.title)}</p>`
   if(receipt) content+=`<p>Your gift will be emailed to ${esc(gift.recipient_email)} on ${date(gift.delivery_at)} at ${time(gift.delivery_at)} (UK time).</p>`
   else {
     const codes=await db(`gift_codes?order_id=eq.${gift.id}&select=code,service_id,state`)
     const services=await db('services?select=id,name')
     html=giftEmail(gift,codes,services)
   }
 } else if(job.kind==='package') {
   const cp=await first(`customer_packages?id=eq.${job.reference_id}`)
   if(!cp || cp.status!=='active') return null
   customer=await first(`customers?id=eq.${cp.customer_id}`)
   const pkg=cp.package_id?await first(`packages?id=eq.${cp.package_id}`):null
   heading='Your package is ready';subject=heading
   content=`<p>Hi ${esc(customer?.first_name || 'there')},</p><p>${esc(cp.custom_name || pkg?.name || 'Your package')} · paid ${money(cp.amount_paid_pence)}.</p><p>Make your bookings before ${date(cp.expires_at)}. Appointments can take place after the package expires.</p><p><a href="https://book.ednicholls.com/?view=my-bookings">View your package and book</a></p>`
   if(job.audience==='admin'){
    heading='Package purchased';subject=`Package purchased — ${cp.custom_name || pkg?.name || 'Package'}`
    content=`<p>${esc(cp.custom_name || pkg?.name || 'Package')} · ${money(cp.amount_paid_pence)}</p><p>Customer: ${esc([customer?.first_name,customer?.last_name].filter(Boolean).join(' '))}</p><p><a href="https://book.ednicholls.com/admin">Open the practitioner dashboard</a></p>`
   }
 } else {
   const change=job.kind==='reschedule'?await first(`booking_time_changes?id=eq.${job.reference_id}`):null
   const b=await first(`bookings?id=eq.${change?.booking_id || job.reference_id}`)
   if(job.kind==='reschedule' && (!change || !b || Date.parse(b.starts_at)!==Date.parse(change.new_starts_at))) return null
   if(!b || (job.kind==='cancellation' ? b.status!=='cancelled' : b.status!=='confirmed')) return null
   if(job.kind==='reminder' && Date.parse(b.starts_at)<=Date.now()) return null
   customer=await first(`customers?id=eq.${b.customer_id}`)
   const service=await first(`services?id=eq.${b.service_id}`)
   heading=job.kind==='cancellation'?'Booking cancelled':job.kind==='reminder'?'Appointment reminder':job.kind==='reschedule'?'Appointment time changed':'Booking confirmed'
   subject=`${heading} — ${date(b.starts_at)} at ${time(b.starts_at)}`
   const paid=(b.notes || '').startsWith('stripe:')
   const gift=await first(`gift_redemptions?booking_id=eq.${b.id}&select=restored_at`)
   content=`<p>${esc(service.name)}</p><p><strong>${date(b.starts_at)} at ${time(b.starts_at)}</strong> (UK time)<br>${service.duration_minutes} minutes</p>`
   if(change) content=`<p>Your appointment has been moved from ${date(change.old_starts_at)} at ${time(change.old_starts_at)} to the time below.</p>`+content
   if(job.kind==='cancellation') content+=`<p>${gift?(gift.restored_at?'Your gift code is available to use again.':'Your gift code has not been restored under the cancellation policy.'):b.customer_package_id?'The session credit has been returned to your package.':paid?'For a card refund, please contact Ed.':''}</p>`
   else content+=`<p>${gift?'Gift applied':b.customer_package_id?'Paid with a package credit.':paid?'Paid online.':`${money(service.price_pence)} payable at the clinic.`}</p>`
   if(job.audience==='admin') content+=`<p>Patient: ${esc([customer?.first_name,customer?.last_name].filter(Boolean).join(' '))}</p><p><a href="https://book.ednicholls.com/admin">Open the admin dashboard for patient details and intake notes</a></p>`
   else if(job.kind!=='cancellation') content+=`<p>Tuscany Wharf, 4a Orsman Rd, London N1 5QJ</p><p>Try to arrive having eaten something light, and bring loose, comfortable clothing.</p><p>Please give at least 24 hours’ notice if you need to cancel.</p><p><a href="https://book.ednicholls.com/?cancel=${encodeURIComponent(b.cancellation_token)}">Cancel this appointment</a></p>`
 }
 const recipient=job.audience==='admin'?'acu@ednicholls.com':customer?.email
 if(!recipient || /@(noemail|deleted)\.local$/.test(recipient)) return null
 return {from:'Ed Nicholls Acupuncture <bookings@ednicholls.com>',to:[recipient],reply_to:'acu@ednicholls.com',subject,html:html || frame(heading,content)}
}
export async function handler(req:Request) {
 if(req.method!=='POST') return new Response('Method not allowed',{status:405})
 const supplied=req.headers.get('X-Internal-Token')
 if(!supplied) return new Response('Unauthorized',{status:401})
 const secret=await first('internal_settings?name=eq.notification_token&select=value')
 if(!secret || supplied!==secret.value) return new Response('Unauthorized',{status:401})
 // Read-only health probe uses the same private worker credential; no email is sent.
 if(req.headers.get('X-Delivery-Check')==='1'){
  const response=await fetch('https://api.resend.com/emails?limit=1',{headers:{Authorization:`Bearer ${env('RESEND_API_KEY')}`}})
  return new Response(JSON.stringify({delivery_access:response.status}),{headers:{'Content-Type':'application/json'}})
 }
 // Delete authentication identities through the supported admin API; failed requests remain queued.
 const deletions=await db('account_deletion_requests?completed_at=is.null&limit=20')
 for(const deletion of deletions) {
   const key=env('SUPABASE_SERVICE_ROLE_KEY')
   const response=await fetch(`${env('SUPABASE_URL')}/auth/v1/admin/users/${deletion.user_id}`,{method:'DELETE',headers:{apikey:key,Authorization:`Bearer ${key}`}})
   await db(`account_deletion_requests?user_id=eq.${deletion.user_id}`,'PATCH',response.ok || response.status===404 ? {completed_at:new Date().toISOString(),last_error:null} : {last_error:`Auth deletion returned ${response.status}`})
 }
 const jobs=await rpc('claim_notifications',{})
 let sent=0, failed=0
 for(const job of jobs) {
   try {
     const body=await message(job)
     let providerId:string|null=null
     if(body) {
       const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env('RESEND_API_KEY')}`,'Content-Type':'application/json','Idempotency-Key':`notification-${job.id}`},body:JSON.stringify(body)})
       if(!response.ok) throw new Error(`Email provider returned ${response.status}`)
       providerId=(await response.json()).id || null
     }
     await db(`notification_jobs?id=eq.${job.id}&attempts=eq.${job.attempts}`,'PATCH',{status:body?'sent':'skipped',sent_at:new Date().toISOString(),last_error:null,...(providerId?{provider_email_id:providerId,provider_delivery_status:'sent'}:{})})
     if(job.kind==='reminder') await db(`bookings?id=eq.${job.reference_id}`,'PATCH',{reminder_sent_at:new Date().toISOString()})
     sent++
   } catch {
     failed++
     await db(`notification_jobs?id=eq.${job.id}&attempts=eq.${job.attempts}`,'PATCH',{last_error:'Delivery not confirmed; retry scheduled.',next_attempt_at:new Date(Date.now()+Math.min(60,2**job.attempts)*60000).toISOString()})
   }
 }
 await checkDelivery()
 return new Response(JSON.stringify({sent,failed}),{headers:{'Content-Type':'application/json'}})
}

// Delivery checks never resend an accepted message. A provider outage cannot trigger duplicate gifts.
async function checkDelivery(){
 try{
  const cutoff=new Date(Date.now()-30*86400000).toISOString(),stale=new Date(Date.now()-300000).toISOString()
  const jobs=await db(`notification_jobs?provider_email_id=not.is.null&sent_at=gte.${cutoff}&or=(delivery_checked_at.is.null,delivery_checked_at.lt.${stale})&order=delivery_checked_at.asc.nullsfirst&limit=10`)
  for(const job of jobs){
   let patch:any={delivery_checked_at:new Date().toISOString()}
   try{
    const response=await fetch(`https://api.resend.com/emails/${encodeURIComponent(job.provider_email_id)}`,{headers:{Authorization:`Bearer ${env('RESEND_API_KEY')}`}})
    if(!response.ok){patch.delivery_check_error=`Delivery status unavailable (${response.status})`}
    else {const data=await response.json();const status=data.last_event;
     if(['sent','delivered','delivery_delayed','bounced','complained','failed','opened','clicked','suppressed'].includes(status)){
      patch.provider_delivery_status=['opened','clicked'].includes(status)?'delivered':status;patch.delivery_check_error=null
     }else patch.delivery_check_error='Provider has not confirmed delivery yet.';
    }
    await db(`notification_jobs?id=eq.${job.id}`,'PATCH',patch)
    if(response.status===429||response.status===401||response.status===403)break;
   }catch{await db(`notification_jobs?id=eq.${job.id}`,'PATCH',{...patch,delivery_check_error:'Delivery status check failed; will retry.'})}
   await new Promise(resolve=>setTimeout(resolve,600))
  }
  // Personalisation drafts are temporary and are not required after payment.
  await db('gift_orders?checkout_draft=not.is.null&or=(status.neq.pending,created_at.lt.'+new Date(Date.now()-86400000).toISOString()+')','PATCH',{checkout_draft:null,recovery_token_hash:null})
 }catch{/* Delivery checks must not interfere with sending due notifications. */}
}
