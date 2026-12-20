import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'
test('notification feed and practitioner purchase alerts',async t=>{
 const db=new PGlite()
 try{
 for(const file of ['tests/baseline.sql','database/booking-integrity.sql','database/payments.sql','database/notifications.sql','database/account-privacy.sql','database/admin-tools.sql','database/subscribers.sql','database/gifts.sql','database/gift-experience.sql','database/admin-notifications.sql'])await db.exec(await readFile(file,'utf8'))
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0]
 const admin=await scalar("insert into auth.users values(gen_random_uuid(),'acu@ednicholls.com',now()) returning id")
 const patient=await scalar("insert into auth.users values(gen_random_uuid(),'patient@example.test',now()) returning id")
 const sid=await scalar("insert into services(slug,name,duration_minutes,price_pence) values('private','Private',60,7000) returning id")
 const payload={buyer_email:'buyer@example.test',recipient_email:'recipient@example.test',sender_name:'Buyer',recipient_name:'Recipient',service_id:sid,quantity:1,delivery_at:new Date(Date.now()+7*86400000).toISOString()}
 const order=await scalar('select stage_gift($1)',[payload])
 await t.test('pending purchase sends no alert; paid scheduled gift alerts immediately once',async()=>{
 assert.equal(await scalar("select count(*)::int from notification_jobs where kind='gift_purchase'"),0)
 await scalar('select complete_checkout($1,$2,$3,$4,$5)',[order.id,'cs_test','pi_test',7000,'gbp'])
 await scalar('select complete_checkout($1,$2,$3,$4,$5)',[order.id,'cs_test','pi_test',7000,'gbp'])
 assert.equal(await scalar("select count(*)::int from notification_jobs where kind='gift_purchase' and audience='admin' and next_attempt_at<=now()"),1)
 })
 for(const kind of ['booking','reschedule','cancellation','package']) await db.query('insert into notification_jobs(kind,reference_id,audience) values($1,gen_random_uuid(),$2)',[kind,'patient'])
 await t.test('package and change jobs gain one admin alert; feed has one item per event',async()=>{
 assert.equal(await scalar("select count(*)::int from notification_jobs where audience='admin' and kind in ('package','reschedule')"),2)
 await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`)
 const feed=await scalar('select admin_notifications()');assert.equal(feed.items.length,5);assert.equal(Number(feed.unread),5)
 const gift=feed.items.find(x=>x.kind==='gift_receipt');assert.equal(gift.amount_pence,7000);assert.equal(gift.person,'Buyer')
 assert.ok(!JSON.stringify(feed).includes('recipient@example.test'));assert.ok(!JSON.stringify(feed).includes('code'))
 await scalar('select admin_mark_notifications_read($1)',[[gift.id]])
 await scalar('select admin_mark_notifications_read($1)',[[gift.id]])
 assert.equal(Number((await scalar('select admin_notifications()')).unread),4)
 assert.equal((await scalar('select admin_notifications(2,2)')).items.length,2)
 })
 await t.test('patient and anonymous users cannot read or mark practice notifications',async()=>{
 await db.exec(`set request.jwt.claim.sub='${patient}'`)
 await assert.rejects(scalar('select admin_notifications()'),/Not authorized/)
 await assert.rejects(scalar('select admin_mark_notifications_read(array[]::uuid[])'),/Not authorized/)
 assert.equal(await scalar('select count(*)::int from admin_notification_reads'),0)
 await db.exec('set role anon')
 await assert.rejects(scalar('select admin_notifications()'),/permission denied/)
 })
 }finally{await db.close()}
})
