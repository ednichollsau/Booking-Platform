import test from 'node:test'
import assert from 'node:assert/strict'
const secrets={STRIPE_WEBHOOK_SECRET:'test-signing-secret',SUPABASE_URL:'https://database.test',SUPABASE_SERVICE_ROLE_KEY:'server-only',SUPABASE_ANON_KEY:'public',STRIPE_SECRET_KEY:'test-key'}
globalThis.Deno={env:{get:key=>secrets[key]},serve:()=>{}}
const {verifySignature,handler:webhook}=await import('../supabase/functions/stripe-webhook/index.ts')
const {handler:checkout}=await import('../supabase/functions/create-checkout-session/index.ts')
const {handler:notifications}=await import('../supabase/functions/_shared/notifications.ts')
const sign=async(body,ts)=>{
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secrets.STRIPE_WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return `t=${ts},v1=${Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${ts}.${body}`))).toString('hex')}`
}
test('Stripe signatures reject forged and stale requests',async()=>{
 const body='{"type":"test"}',now=Date.now(),ts=Math.floor(now/1000)
 assert.equal(await verifySignature(body,await sign(body,ts),secrets.STRIPE_WEBHOOK_SECRET,now),true)
 assert.equal(await verifySignature(body+'x',await sign(body,ts),secrets.STRIPE_WEBHOOK_SECRET,now),false)
 assert.equal(await verifySignature(body,await sign(body,ts-301),secrets.STRIPE_WEBHOOK_SECRET,now),false)
})
test('email endpoints reject anonymous callers before accessing data',async()=>{
 const old=globalThis.fetch;globalThis.fetch=()=>{throw new Error('Must not access data')}
 try {assert.equal((await notifications(new Request('https://test',{method:'POST'}))).status,401)} finally {globalThis.fetch=old}
})
test('clinical text stays in Supabase and never enters Stripe metadata',async()=>{
 const old=globalThis.fetch,calls=[]
 globalThis.fetch=async(url,options={})=>{
  calls.push({url:String(url),...options})
  if(String(url).includes('/services?')) return Response.json([{name:'Appointment'}])
  if(String(url).endsWith('/rpc/stage_checkout')) return Response.json({id:'00000000-0000-0000-0000-000000000001',amount:3000})
  if(String(url).includes('api.stripe.com')) return Response.json({id:'cs_test',url:'https://checkout.stripe.com/test'})
  return Response.json([])
 }
 try {
  const reason='private clinical information '.repeat(50)
  const result=await checkout(new Request('https://test',{method:'POST',body:JSON.stringify({booking:{email:'patient@example.test',service_id:'00000000-0000-0000-0000-000000000002',starts_at:'2027-01-07T18:00Z',ends_at:'2027-01-07T18:45Z',reason}})}))
  assert.equal(result.status,200)
  const stored=JSON.parse(calls.find(c=>c.url.endsWith('/rpc/stage_checkout')).body)
  assert.equal(stored.p_payload.reason,reason)
  const stripe=calls.find(c=>c.url.includes('api.stripe.com'))
  assert.equal(String(stripe.body).includes('clinical'),false)
  assert.deepEqual([...stripe.body.keys()].filter(k=>k.startsWith('metadata')),['metadata[type]','metadata[pending_id]'])
 } finally {globalThis.fetch=old}
})
test('transient payment processing errors request a retry rather than reporting a refund',async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>new Response('down',{status:503})
 try {
  const body=JSON.stringify({id:'evt_test',type:'checkout.session.completed',data:{object:{id:'cs_test',payment_status:'paid',metadata:{pending_id:'00000000-0000-0000-0000-000000000001'},payment_intent:'pi_test',amount_total:3000,currency:'gbp'}}})
  const response=await webhook(new Request('https://test',{method:'POST',headers:{'stripe-signature':await sign(body,Math.floor(Date.now()/1000))},body}))
  assert.equal(response.status,500)
 } finally {globalThis.fetch=old}
})
test('change email uses old and new London times across clock change',async()=>{
 const old=globalThis.fetch;let email
 secrets.RESEND_API_KEY='test-resend'
 globalThis.fetch=async(url,options={})=>{
 const path=String(url)
 if(path.includes('internal_settings'))return Response.json([{value:'internal'}])
 if(path.includes('account_deletion_requests'))return Response.json([])
 if(path.includes('/rpc/claim_notifications'))return Response.json([{id:'job',kind:'reschedule',reference_id:'change',audience:'patient',attempts:1}])
 if(path.includes('booking_time_changes'))return Response.json([{booking_id:'booking',old_starts_at:'2026-10-22T17:00:00Z',new_starts_at:'2026-10-29T18:00:00Z'}])
 if(path.includes('/bookings?'))return Response.json([{id:'booking',customer_id:'customer',service_id:'service',status:'confirmed',starts_at:'2026-10-29T18:00:00Z',cancellation_token:'cancel'}])
 if(path.includes('/customers?'))return Response.json([{email:'patient@example.test',first_name:'Test'}])
 if(path.includes('/services?'))return Response.json([{name:'Multi',duration_minutes:45,price_pence:3500}])
 if(path==='https://api.resend.com/emails'){email=JSON.parse(options.body);return Response.json({id:'sent'})}
 return Response.json([])
 }
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.match(email.subject,/Appointment time changed/);assert.match(email.html,/22 October 2026 at 18:00/);assert.match(email.html,/29 October 2026 at 18:00/)}finally{globalThis.fetch=old}
})
test('gift checkout uses server quote and does not put recipient or message in Stripe',async()=>{
 const old=globalThis.fetch,calls=[];globalThis.fetch=async(url,options={})=>{calls.push({url:String(url),...options});if(String(url).endsWith('/rpc/stage_gift'))return Response.json({id:'00000000-0000-0000-0000-000000000003',amount:16000,title:'Mixed gift'});if(String(url).includes('api.stripe.com'))return Response.json({id:'cs_gift',url:'https://checkout.stripe.com/test'});return Response.json([])};
 try{const r=await checkout(new Request('https://test',{method:'POST',body:JSON.stringify({gift:{buyer_email:'buyer@example.test',recipient_email:'recipient@example.test',message:'private gift message',price:1},returnUrl:'https://book.ednicholls.com/gifts.html'})}));assert.equal(r.status,200);const request=calls.find(c=>c.url.includes('api.stripe.com'));assert.equal(request.body.get('line_items[0][price_data][unit_amount]'),'16000');assert.equal(request.body.get('metadata[type]'),'gift');assert.match(request.body.get('success_url'),/^https:\/\/book.ednicholls.com\/\?stripe_success=1&type=gift/);assert.match(request.body.get('cancel_url'),/type=gift.*#gift_restore=[a-f0-9]{64}$/);assert.ok(calls.some(c=>c.url.includes('gift_orders?')&&JSON.parse(c.body).recovery_token_hash));assert.ok(!String(request.body).includes('recipient'));assert.ok(!String(request.body).includes('private+gift'));}finally{globalThis.fetch=old}
});
test('gift delivery sends individual codes with escaped message and no expiry',async()=>{
 const old=globalThis.fetch;let email;globalThis.fetch=async(url,options={})=>{const p=String(url);if(p.includes('internal_settings'))return Response.json([{value:'internal'}]);if(p.includes('account_deletion_requests'))return Response.json([]);if(p.includes('/rpc/claim_notifications'))return Response.json([{id:'gift-job',kind:'gift',reference_id:'gift-order',audience:'patient',attempts:1}]);if(p.includes('gift_orders'))return Response.json([{id:'gift-order',status:'paid',recipient_name:'Jamie',recipient_email:'recipient@example.test',sender_name:'Alex',title:'Two treatments',message:'<script>bad</script>'}]);if(p.includes('gift_codes'))return Response.json([{code:'A'.repeat(32),service_id:'private',state:'available'},{code:'B'.repeat(32),service_id:'multi',state:'available'}]);if(p.includes('services'))return Response.json([{id:'private',name:'Private'},{id:'multi',name:'Multi-bed'}]);if(p==='https://api.resend.com/emails'){email=JSON.parse(options.body);return Response.json({id:'sent'})}return Response.json([])};
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.deepEqual(email.to,['recipient@example.test']);assert.match(email.html,/AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAAA/);assert.match(email.html,/BBBBBBBB-BBBBBBBB-BBBBBBBB-BBBBBBBB/);assert.match(email.html,/No expiry/);assert.ok(!email.html.includes('<script>'));}finally{globalThis.fetch=old}
});

test('delivery tracking records bounces without resending an accepted gift',async()=>{
 const old=globalThis.fetch,patches=[];let sends=0;
 globalThis.fetch=async(url,options={})=>{const p=String(url);
 if(p.includes('internal_settings'))return Response.json([{value:'internal'}]);
 if(p.includes('/rpc/claim_notifications'))return Response.json([]);
 if(p.includes('notification_jobs?provider_email_id'))return Response.json([{id:'tracked',provider_email_id:'email-1'}]);
 if(p==='https://api.resend.com/emails/email-1')return Response.json({last_event:'bounced'});
 if(p==='https://api.resend.com/emails'){sends++;throw Error('Must not resend')}
 if(options.method==='PATCH')patches.push(JSON.parse(options.body));
 return Response.json([])};
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.equal(sends,0);assert.ok(patches.some(p=>p.provider_delivery_status==='bounced'&&p.delivery_check_error===null))}finally{globalThis.fetch=old}
});
test('delivery tracking permission failure is visible and does not change acceptance',async()=>{
 const old=globalThis.fetch,patches=[];
 globalThis.fetch=async(url,options={})=>{const p=String(url);
 if(p.includes('internal_settings'))return Response.json([{value:'internal'}]);
 if(p.includes('notification_jobs?provider_email_id'))return Response.json([{id:'tracked',provider_email_id:'email-1'}]);
 if(p==='https://api.resend.com/emails/email-1')return new Response('',{status:403});
 if(options.method==='PATCH')patches.push(JSON.parse(options.body));
 return Response.json([])};
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.ok(patches.some(p=>p.delivery_check_error?.includes('403')));assert.ok(!patches.some(p=>p.provider_delivery_status))}finally{globalThis.fetch=old}
});
test('buyer confirmation goes to buyer only and contains delivery details, never redemption codes',async()=>{
 const old=globalThis.fetch;let email;
 globalThis.fetch=async(url,options={})=>{const p=String(url);
 if(p.includes('internal_settings'))return Response.json([{value:'internal'}]);
 if(p.includes('/rpc/claim_notifications'))return Response.json([{id:'receipt-job',kind:'gift_receipt',reference_id:'order',audience:'patient',attempts:1}]);
 if(p.includes('gift_orders?')&&options.method!=='PATCH')return Response.json([{status:'paid',buyer_email:'buyer@example.test',recipient_email:'recipient@example.test',recipient_name:'Recipient',sender_name:'Buyer',title:'Mixed — 4 Sessions',delivery_at:'2026-12-25T09:00:00Z'}]);
 if(p.includes('gift_codes?'))throw Error('Buyer receipt must not fetch bearer codes');
 if(p==='https://api.resend.com/emails'){email=JSON.parse(options.body);return Response.json({id:'receipt-provider'})}
 return Response.json([])};
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.deepEqual(email.to,['buyer@example.test']);assert.match(email.html,/recipient@example.test/);assert.match(email.html,/25 December 2026 at 09:00/);assert.match(email.html,/Mixed — 4 Sessions/);assert.ok(!/NOTVALID|PREVIEW|DEMO/.test(email.html))}finally{globalThis.fetch=old}
});
test('gift-funded appointment emails say Gift applied without asking for payment',async()=>{
 const old=globalThis.fetch;let email;
 globalThis.fetch=async(url,options={})=>{const p=String(url);
 if(p.includes('internal_settings'))return Response.json([{value:'internal'}]);
 if(p.includes('/rpc/claim_notifications'))return Response.json([{id:'booking-job',kind:'booking',reference_id:'booking',audience:'patient',attempts:1}]);
 if(p.includes('/bookings?'))return Response.json([{id:'booking',customer_id:'customer',service_id:'service',status:'confirmed',starts_at:'2027-01-07T18:00:00Z',cancellation_token:'token'}]);
 if(p.includes('/customers?'))return Response.json([{email:'recipient@example.test'}]);
 if(p.includes('/services?'))return Response.json([{name:'Private Acupuncture',duration_minutes:60,price_pence:7000}]);
 if(p.includes('/gift_redemptions?'))return Response.json([{restored_at:null}]);
 if(p==='https://api.resend.com/emails'){email=JSON.parse(options.body);return Response.json({id:'booking-provider'})}
 return Response.json([])};
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.match(email.html,/Gift applied/);assert.ok(!email.html.includes('payable at the clinic'));assert.match(email.html,/cancel=token/)}finally{globalThis.fetch=old}
});

test('gift purchase alert goes only to practitioner without gift codes or private message',async()=>{
 const old=globalThis.fetch;let email
 globalThis.fetch=async(url,options={})=>{const p=String(url)
 if(p.includes('internal_settings'))return Response.json([{value:'internal'}])
 if(p.includes('/rpc/claim_notifications'))return Response.json([{id:'purchase-job',kind:'gift_purchase',reference_id:'order',audience:'admin',attempts:1}])
 if(p.includes('/gift_orders?')&&options.method!=='PATCH')return Response.json([{id:'order',status:'paid',title:'Private treatment',sender_name:'Buyer <script>',buyer_email:'buyer@example.test',recipient_name:'Recipient',message:'PRIVATE MESSAGE',delivery_at:'2027-01-01T09:00:00Z'}])
 if(p.includes('/pending_checkouts?'))return Response.json([{status:'completed',expected_amount:7000}])
 if(p.includes('/gift_codes?'))throw Error('Admin alert must not read bearer codes')
 if(p==='https://api.resend.com/emails'){email=JSON.parse(options.body);assert.equal(options.headers['Idempotency-Key'],'notification-purchase-job');return Response.json({id:'sent'})}
 return Response.json([])}
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.deepEqual(email.to,['acu@ednicholls.com']);assert.match(email.subject,/Gift card purchased/);assert.match(email.html,/£70.00/);assert.match(email.html,/Buyer &lt;script&gt;/);assert.ok(!email.html.includes('PRIVATE MESSAGE'))}finally{globalThis.fetch=old}
})
test('package purchase alert addresses practitioner rather than customer',async()=>{
 const old=globalThis.fetch;let email
 globalThis.fetch=async(url,options={})=>{const p=String(url)
 if(p.includes('internal_settings'))return Response.json([{value:'internal'}])
 if(p.includes('/rpc/claim_notifications'))return Response.json([{id:'package-job',kind:'package',reference_id:'package',audience:'admin',attempts:1}])
 if(p.includes('/customer_packages?'))return Response.json([{status:'active',customer_id:'customer',package_id:'package',amount_paid_pence:24000,expires_at:'2027-12-20'}])
 if(p.includes('/customers?'))return Response.json([{first_name:'Test',email:'patient@example.test'}])
 if(p.includes('/packages?'))return Response.json([{name:'Private package'}])
 if(p==='https://api.resend.com/emails'){email=JSON.parse(options.body);return Response.json({id:'sent'})}
 return Response.json([])}
 try{await notifications(new Request('https://test',{method:'POST',headers:{'X-Internal-Token':'internal'}}));assert.deepEqual(email.to,['acu@ednicholls.com']);assert.match(email.subject,/Package purchased/);assert.match(email.html,/£240.00/);assert.ok(!email.html.includes('Hi Test'))}finally{globalThis.fetch=old}
})
