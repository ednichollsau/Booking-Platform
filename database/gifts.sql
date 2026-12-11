-- Feature branch only. Apply after existing booking/payment/notification migrations.
-- Gift bearer codes are private: never exposed by table reads or included in logs.
create table public.gift_orders (
 id uuid primary key references pending_checkouts(id), buyer_email text not null,
 recipient_email text not null, recipient_name text not null, sender_name text not null,
 message text not null default '', delivery_at timestamptz not null,
 title text not null, contents jsonb not null, status text not null default 'pending'
 check(status in ('pending','paid','cancelled')), created_at timestamptz not null default now()
);
create table public.gift_codes (
 id uuid primary key default gen_random_uuid(), order_id uuid not null references gift_orders(id),
 code text unique not null default upper(replace(gen_random_uuid()::text,'-','')),
 service_id uuid not null references services(id), state text not null default 'available'
 check(state in ('available','redeemed','cancelled')), booking_id uuid references bookings(id),
 request_id uuid unique, created_at timestamptz not null default now()
);
create table public.gift_redemptions (
 booking_id uuid primary key references bookings(id), code_id uuid not null references gift_codes(id),
 request_id uuid unique not null, redeemed_at timestamptz not null default now(), restored_at timestamptz
);
alter table gift_orders enable row level security;
alter table gift_codes enable row level security;
alter table gift_redemptions enable row level security;
revoke all on gift_orders,gift_codes,gift_redemptions from public,anon,authenticated;
grant all on gift_orders,gift_codes,gift_redemptions to service_role;
alter table pending_checkouts drop constraint pending_checkouts_kind_check;
alter table pending_checkouts add constraint pending_checkouts_kind_check check(kind in ('booking','package','gift'));

create function public.stage_gift(p_payload jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare amount integer; title text; contents jsonb; n integer; oid uuid; delivery timestamptz;
begin
 if length(p_payload::text)>5000 then raise exception 'Gift details are too long'; end if;
 if coalesce(p_payload->>'buyer_email','') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 or coalesce(p_payload->>'recipient_email','') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 or length(trim(coalesce(p_payload->>'recipient_name','')))=0 or length(trim(coalesce(p_payload->>'sender_name','')))=0
 or length(coalesce(p_payload->>'sender_name',''))>100 or length(coalesce(p_payload->>'recipient_name',''))>100
 or length(coalesce(p_payload->>'buyer_email',''))>254 or length(coalesce(p_payload->>'recipient_email',''))>254
 or length(coalesce(p_payload->>'message',''))>1000 then raise exception 'Check your gift details'; end if;
 delivery:=coalesce(nullif(p_payload->>'delivery_at','')::timestamptz,now());
 if delivery>now()+interval '1 year' then raise exception 'Choose a delivery date within one year'; end if;
 if nullif(p_payload->>'package_id','') is not null then
 select p.price_pence,p.name,jsonb_agg(jsonb_build_object('service_id',s.id,'name',s.name,'quantity',pc.quantity))
 into amount,title,contents from packages p join package_contents pc on pc.package_id=p.id join services s on s.id=pc.service_id
 where p.id=(p_payload->>'package_id')::uuid and p.active group by p.id
 having bool_and(s.active) and sum(pc.quantity)=p.total_sessions;
 else
 n:=(p_payload->>'quantity')::integer;
 if n is null or n<1 or n>20 then raise exception 'Choose between 1 and 20 treatments'; end if;
 select s.price_pence*n,s.name,jsonb_build_array(jsonb_build_object('service_id',s.id,'name',s.name,'quantity',n))
 into amount,title,contents from services s where s.id=(p_payload->>'service_id')::uuid and s.active;
 end if;
 if amount is null or amount<=0 or contents is null then raise exception 'Gift unavailable'; end if;
 insert into pending_checkouts(kind,payload,expected_amount) values('gift','{}',amount) returning id into oid;
 insert into gift_orders(id,buyer_email,recipient_email,recipient_name,sender_name,message,delivery_at,title,contents)
 values(oid,lower(trim(p_payload->>'buyer_email')),lower(trim(p_payload->>'recipient_email')),trim(p_payload->>'recipient_name'),trim(p_payload->>'sender_name'),coalesce(p_payload->>'message',''),greatest(now(),delivery),title,contents);
 return jsonb_build_object('id',oid,'amount',amount,'title',title);
end $$;
revoke all on function stage_gift(jsonb) from public,anon,authenticated;
grant execute on function stage_gift(jsonb) to service_role;

alter function complete_checkout(uuid,text,text,integer,text) rename to complete_checkout_without_gifts;
create function public.complete_checkout(p_id uuid,p_session text,p_payment_intent text,p_amount integer,p_currency text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c pending_checkouts%rowtype; g gift_orders%rowtype; item jsonb;
begin
 perform pg_advisory_xact_lock(20371022);
 select * into c from pending_checkouts where id=p_id for update;
 if not found then raise exception 'Checkout record missing'; end if;
 if c.kind<>'gift' then return complete_checkout_without_gifts(p_id,p_session,p_payment_intent,p_amount,p_currency); end if;
 if c.stripe_session_id is not null and c.stripe_session_id<>p_session then raise exception 'Checkout session mismatch'; end if;
 if c.status<>'pending' then return jsonb_build_object('status',c.status); end if;
 update pending_checkouts set stripe_session_id=p_session,payment_intent=p_payment_intent where id=p_id;
 if c.expected_amount is distinct from p_amount or p_currency is distinct from 'gbp' then
 update pending_checkouts set status='refund_required',failure_reason='Gift payment mismatch' where id=p_id;
 return jsonb_build_object('status','refund_required'); end if;
 select * into strict g from gift_orders where id=p_id for update;
 for item in select * from jsonb_array_elements(g.contents) loop
 insert into gift_codes(order_id,service_id) select p_id,(item->>'service_id')::uuid from generate_series(1,(item->>'quantity')::integer);
 end loop;
 update gift_orders set status='paid' where id=p_id;
 update pending_checkouts set status='completed' where id=p_id;
 insert into notification_jobs(kind,reference_id,audience,next_attempt_at) values('gift',p_id,'patient',g.delivery_at),('gift_receipt',p_id,'patient',now()) on conflict do nothing;
 perform wake_notification_worker();
 return jsonb_build_object('status','completed');
end $$;
revoke all on function complete_checkout(uuid,text,text,integer,text) from public,anon,authenticated;
grant execute on function complete_checkout(uuid,text,text,integer,text) to service_role;

create function public.validate_gift(p_code text,p_service_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare g gift_codes%rowtype; label text;
begin
 select c.* into g from gift_codes c join gift_orders o on o.id=c.order_id where c.code=upper(regexp_replace(p_code,'[^a-zA-Z0-9]','','g')) and o.status='paid';
 if not found then return jsonb_build_object('valid',false,'message','Please check your gift code.'); end if;
 if g.state<>'available' then return jsonb_build_object('valid',false,'message','This gift code is no longer available.'); end if;
 if g.service_id is distinct from p_service_id then
 select name into label from services where id=g.service_id;
 return jsonb_build_object('valid',false,'message','This code is for '||label||'.'); end if;
 return jsonb_build_object('valid',true,'message','Gift applied');
end $$;
revoke all on function validate_gift(text,uuid) from public;
grant execute on function validate_gift(text,uuid) to anon,authenticated,service_role;

create function public.redeem_gift(p_code text,p_request_id uuid,p_booking jsonb) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare g gift_codes%rowtype; bid uuid; b jsonb:=p_booking; cid uuid;
begin
 perform pg_advisory_xact_lock(20371022);
 if p_request_id is null or length(b::text)>50000 then raise exception 'Invalid booking request'; end if;
 select c.* into g from gift_codes c join gift_orders o on o.id=c.order_id where c.code=upper(regexp_replace(p_code,'[^a-zA-Z0-9]','','g')) and o.status='paid' for update of c;
 if not found then raise exception 'Please check your gift code.'; end if;
 select booking_id into bid from gift_redemptions where code_id=g.id and request_id=p_request_id;
 if found then return bid; end if;
 if g.state<>'available' then raise exception 'This gift code is no longer available.'; end if;
 if g.service_id is distinct from (b->>'p_service_id')::uuid then raise exception 'This code is for a different treatment.'; end if;
 if auth.uid() is not null then
 select id into cid from customers where auth_user_id=auth.uid();
 end if;
 if cid is not null then
 insert into bookings(customer_id,service_id,starts_at,ends_at,intake_response,status,session_consent_ack_at)
 values(cid,g.service_id,(b->>'p_starts_at')::timestamptz,(b->>'p_ends_at')::timestamptz,b->'p_intake_response','confirmed',now()) returning id into bid;
 else
 bid:=create_anonymous_booking(p_email=>b->>'p_email',p_first_name=>b->>'p_first_name',p_last_name=>b->>'p_last_name',p_phone=>b->>'p_phone',
 p_date_of_birth=>nullif(b->>'p_date_of_birth','')::date,p_gender=>b->>'p_gender',p_address=>b->>'p_address',
 p_emergency_contact_name=>b->>'p_emergency_contact_name',p_emergency_contact_phone=>b->>'p_emergency_contact_phone',p_emergency_contact_relationship=>b->>'p_emergency_contact_relationship',
 p_service_id=>g.service_id,p_starts_at=>(b->>'p_starts_at')::timestamptz,p_ends_at=>(b->>'p_ends_at')::timestamptz,p_intake_response=>b->'p_intake_response',p_general_consent_version=>b->>'p_general_consent_version');
 end if;
 update gift_codes set state='redeemed',booking_id=bid,request_id=p_request_id where id=g.id;
 insert into gift_redemptions(booking_id,code_id,request_id) values(bid,g.id,p_request_id);
 return bid;
end $$;
revoke all on function redeem_gift(text,uuid,jsonb) from public;
grant execute on function redeem_gift(text,uuid,jsonb) to anon,authenticated,service_role;

create function public.gift_booking_changes() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if exists(select 1 from gift_redemptions where booking_id=old.id) then
 if (new.service_id,new.customer_id,new.customer_package_id) is distinct from (old.service_id,old.customer_id,old.customer_package_id) then raise exception 'Cancel and rebook to change a gifted treatment'; end if;
 if old.status='confirmed' and new.status='cancelled' and old.starts_at>=now()+interval '24 hours' then
 update gift_codes set state='available',booking_id=null,request_id=null where booking_id=old.id and state='redeemed';
 update gift_redemptions set restored_at=now() where booking_id=old.id;
 end if;
 end if;
 return new;
end $$;
revoke all on function gift_booking_changes() from public,anon,authenticated;
create trigger gift_booking_changes before update on bookings for each row execute function gift_booking_changes();

create function public.admin_gifts() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not is_admin() then raise exception 'Not authorized'; end if;
 return coalesce((select jsonb_agg(row_to_json(r)) from (select o.id,o.title,o.buyer_email,o.recipient_name,o.recipient_email,o.delivery_at,o.status,o.created_at,
 (select count(*) from gift_codes c where c.order_id=o.id and c.state='available') as remaining,
 (select count(*) from gift_codes c where c.order_id=o.id) as total,
 (select status from notification_jobs n where n.reference_id=o.id and n.kind='gift') as delivery_status
 from gift_orders o order by o.created_at desc limit 200) r),'[]'::jsonb);
end $$;
revoke all on function admin_gifts() from public,anon;
grant execute on function admin_gifts() to authenticated,service_role;

-- Delayed gifts must get a fresh retry window when delivery actually starts.
alter table notification_jobs add column first_attempt_at timestamptz;
update notification_jobs set first_attempt_at=created_at where attempts>0;
create or replace function public.claim_notifications() returns setof public.notification_jobs language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into notification_jobs(kind,reference_id,audience)
 select 'reminder',id,'patient' from bookings where status='confirmed' and reminder_sent_at is null
 and starts_at>now() and starts_at<=now()+interval '24 hours' on conflict do nothing;
 update notification_jobs set status='needs_review',last_error='Automatic retry limit reached. Check delivery before retrying.'
 where status='pending' and (attempts>=10 or (attempts>0 and coalesce(first_attempt_at,created_at)<now()-interval '23 hours'));
 return query with due as (select id from notification_jobs where status='pending' and next_attempt_at<=now()
 order by created_at for update skip locked limit 25)
 update notification_jobs n set first_attempt_at=coalesce(n.first_attempt_at,now()),attempts=n.attempts+1,next_attempt_at=now()+interval '10 minutes'
 from due where n.id=due.id returning n.*;
end $$;
revoke all on function public.claim_notifications() from public,anon,authenticated;
grant execute on function public.claim_notifications() to service_role;


create function public.admin_gift_action(p_id uuid,p_action text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not is_admin() then raise exception 'Not authorized'; end if;
 perform pg_advisory_xact_lock(20371022);
 perform 1 from gift_orders where id=p_id and status='paid' for update;
 if not found then raise exception 'Paid gift not found'; end if;
 if p_action='cancel' then
 if exists(select 1 from gift_codes where order_id=p_id and state='redeemed') then raise exception 'A treatment has been used. Review this gift manually.'; end if;
 update gift_codes set state='cancelled' where order_id=p_id;
 update gift_orders set status='cancelled' where id=p_id;
 update notification_jobs set status='skipped' where reference_id=p_id and kind='gift' and status='pending';
 elsif p_action='resend' then
 -- Use a distinct job identity, only after successful delivery. Never reset ambiguous jobs.
 if not exists(select 1 from notification_jobs where reference_id=p_id and kind='gift' and status='sent') then raise exception 'Original delivery is not confirmed; review delivery status first.'; end if;
 if exists(select 1 from notification_jobs where reference_id=p_id and kind like 'gift_resend%' and created_at>now()-interval '5 minutes') then raise exception 'Please wait before resending again'; end if;
 insert into notification_jobs(kind,reference_id,audience) values('gift_resend_'||gen_random_uuid()::text,p_id,'patient');
 perform wake_notification_worker();
 else raise exception 'Unknown action'; end if;
end $$;
revoke all on function admin_gift_action(uuid,text) from public,anon;
grant execute on function admin_gift_action(uuid,text) to authenticated;

-- Dashboard reads only payment linkage, never bearer codes.
create function public.admin_gift_redemptions() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not is_admin() then raise exception 'Not authorized'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('booking_id',r.booking_id,'order_id',c.order_id,'redeemed_at',r.redeemed_at,'restored_at',r.restored_at))
 from gift_redemptions r join gift_codes c on c.id=r.code_id),'[]'::jsonb);
end $$;
revoke all on function admin_gift_redemptions() from public,anon;
grant execute on function admin_gift_redemptions() to authenticated,service_role;

-- A future scheduled delivery is not a failed or overdue notification.
create or replace function public.admin_operational_issues() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not public.is_admin() then raise exception 'Not authorized'; end if;
 return jsonb_build_object(
 'payments',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'session',stripe_session_id,'status',status,'reason',failure_reason,'created_at',created_at)),'[]'::jsonb)
 from pending_checkouts where status='refund_required' or (status='pending' and payment_intent is not null)),
 'emails',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'reference_id',reference_id,'status',status,'attempts',attempts,'error',last_error)),'[]'::jsonb)
 from notification_jobs where status='needs_review' or (status='pending' and (attempts>0 or next_attempt_at<now()-interval '10 minutes'))));
end $$;
