import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'

test('private note permissions and phased admin MFA',async t=>{
 const db=new PGlite()
 try {
  for(const file of ['tests/baseline.sql','database/booking-integrity.sql','database/payments.sql','database/notifications.sql','database/account-privacy.sql','database/admin-security.sql','database/practitioner-note-access.sql']) await db.exec(await readFile(new URL('../'+file,import.meta.url),'utf8'))
  const uid='00000000-0000-4000-8000-000000000001',admin='00000000-0000-4000-8000-000000000002'
  await db.exec(`insert into auth.users values('${uid}','test@example.test',now()),('${admin}','acu@ednicholls.com',now());`)
  const cid=(await db.query(`insert into customers(auth_user_id,email,notes) values('${uid}','test@example.test','PRIVATE OVERVIEW') returning id`)).rows[0].id
  const sid=(await db.query(`insert into services(slug,name,duration_minutes,price_pence) values('test','Test',45,3500) returning id`)).rows[0].id
  await db.exec('set session_replication_role=replica')
  const bid=(await db.query(`insert into bookings(customer_id,service_id,starts_at,ends_at,practitioner_journal,notes) values('${cid}','${sid}',now()-interval '2 hours',now()-interval '75 minutes','PRIVATE JOURNAL','INTERNAL') returning id`)).rows[0].id
  await db.exec('set session_replication_role=origin')
  const as=async(id,aal='aal1')=>db.exec(`reset role;set request.jwt.claim.sub='${id}';set request.jwt.claims='{"aal":"${aal}","role":"authenticated"}';set role authenticated;`)
  await t.test('customers retain own appointment and cancellation access but cannot select notes',async()=>{
   await as(uid)
   assert.equal((await db.query('select id,cancellation_token from bookings')).rows.length,1)
   for(const sql of ['select notes from customers','select practitioner_journal from bookings','select notes from bookings','select * from bookings','select * from customers','select * from admin_bookings()','select * from admin_customers()','select admin_security_status()','select admin_enable_mfa()']) await assert.rejects(db.query(sql),/permission|Administrator|Verify/i)
   const data=(await db.query('select export_my_data() as data')).rows[0].data
   assert.equal(JSON.stringify(data).includes('PRIVATE'),false)
   assert.equal(JSON.stringify(data).includes('INTERNAL'),false)
   await assert.rejects(db.query(`update customers set notes='replacement' where id='${cid}'`),/Protected/)
  })
  await t.test('existing administrator can read and save notes before MFA activation',async()=>{
   await as(admin)
   assert.equal((await db.query('select is_admin() as allowed')).rows[0].allowed,true)
   assert.equal((await db.query('select practitioner_journal from admin_bookings()')).rows[0].practitioner_journal,'PRIVATE JOURNAL')
   await db.exec(`update bookings set practitioner_journal='UPDATED',status='completed' where id='${bid}';update customers set notes='UPDATED' where id='${cid}';`)
   assert.equal((await db.query('select practitioner_journal from admin_bookings()')).rows[0].practitioner_journal,'UPDATED')
   await assert.rejects(db.query('select admin_enable_mfa()'),/Verify/)
  })
  await t.test('verified activation persists and password-only sessions lose admin access',async()=>{
   await as(admin,'aal2');await db.query('select admin_enable_mfa()')
   await as(admin)
   assert.equal((await db.query('select is_admin() as allowed')).rows[0].allowed,false)
   assert.equal((await db.query('select admin_security_status() as s')).rows[0].s.required,true)
   await assert.rejects(db.query('select * from admin_bookings()'),/verification/)
   assert.equal((await db.query('select id from bookings')).rows.length,0)
   assert.equal((await db.query(`update bookings set status='cancelled' where id='${bid}' returning id`)).rows.length,0)
   await assert.rejects(db.query('select delete_my_account()'),/administrator account/)
   await assert.rejects(db.query('update app_private.admin_security set mfa_required=false'),/permission/)
   await as(admin,'aal2')
   assert.equal((await db.query('select is_admin() as allowed')).rows[0].allowed,true)
   assert.equal((await db.query('select status from admin_bookings()')).rows[0].status,'completed')
  })
  await t.test('anonymous users cannot read notes or activate MFA',async()=>{
   await db.exec("reset role;set request.jwt.claim.sub='';set request.jwt.claims='{}';set role anon;")
   for(const sql of ['select practitioner_journal from bookings','select notes from customers','select admin_enable_mfa()','select * from admin_bookings()'])await assert.rejects(db.query(sql),/permission/)
  })
 }finally{await db.close()}
})
