-- Additive first phase; existing access stays available until verified MFA activation.
create schema if not exists app_private;
revoke all on schema app_private from public,anon,authenticated;
create table if not exists app_private.admin_security (
 user_id uuid primary key references auth.users(id),
 mfa_required boolean not null default false,
 enabled_at timestamptz
);
alter table app_private.admin_security enable row level security;
revoke all on app_private.admin_security from public,anon,authenticated;
create or replace function public.is_admin_identity() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from auth.users where id=auth.uid() and email='acu@ednicholls.com' and email_confirmed_at is not null)
$$;
revoke all on function public.is_admin_identity() from public,anon;
grant execute on function public.is_admin_identity() to authenticated;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select public.is_admin_identity() and (
  not exists(select 1 from app_private.admin_security where user_id=auth.uid() and mfa_required)
  or coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal','')='aal2')
$$;
create or replace function public.admin_security_status() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 if not public.is_admin_identity() then raise exception 'Administrator access required'; end if;
 return jsonb_build_object('required',exists(select 1 from app_private.admin_security where user_id=auth.uid() and mfa_required), 'allowed',public.is_admin());
end $$;
create or replace function public.admin_enable_mfa() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not public.is_admin_identity() or coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal','') <> 'aal2' then
  raise exception 'Verify your authenticator before enabling MFA';
 end if;
 insert into app_private.admin_security(user_id,mfa_required,enabled_at) values(auth.uid(),true,now())
 on conflict(user_id) do update set mfa_required=true,enabled_at=coalesce(app_private.admin_security.enabled_at,excluded.enabled_at);
 return jsonb_build_object('required',true,'allowed',true);
end $$;
create or replace function public.admin_bookings() returns setof public.bookings
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 if not public.is_admin() then raise exception 'Administrator verification required'; end if;
 return query select * from public.bookings order by starts_at;
end $$;
create or replace function public.admin_customers() returns setof public.customers
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 if not public.is_admin() then raise exception 'Administrator verification required'; end if;
 return query select * from public.customers order by created_at desc;
end $$;
revoke all on function public.admin_security_status(),public.admin_enable_mfa(),public.admin_bookings(),public.admin_customers() from public,anon;
grant execute on function public.admin_security_status(),public.admin_enable_mfa(),public.admin_bookings(),public.admin_customers() to authenticated;
create or replace function public.delete_my_account() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c customers%rowtype; count_cancelled integer; uid uuid:=auth.uid();
begin
 if uid is null then raise exception 'Not authenticated'; end if;
 if public.is_admin_identity() then raise exception 'Please contact support to close the administrator account'; end if;
 perform pg_advisory_xact_lock(20371022);
 select * into c from customers where auth_user_id=uid for update;
 insert into account_deletion_requests(user_id) values(uid) on conflict do nothing;
 if c.id is not null then
   update bookings set status='cancelled' where customer_id=c.id and status='confirmed' and starts_at>now();
   get diagnostics count_cancelled=row_count;
   update customers set clinical_retention_until=greatest(
     coalesce((select max(starts_at) from bookings where customer_id=c.id),c.created_at)+interval '8 years',
     c.date_of_birth::timestamptz+interval '21 years'),
     email='deleted+'||c.id||'@deleted.local',first_name='Deleted',last_name='User',phone=null,date_of_birth=null,gender=null,address=null,
     emergency_contact_name=null,emergency_contact_phone=null,emergency_contact_relationship=null,notes=null,auth_user_id=null
   where id=c.id;
   update audit_log set actor_email=null,old_data=null,new_data=null where actor_id=uid or (table_name='customers' and row_id=c.id)
     or (table_name='bookings' and row_id in(select id from bookings where customer_id=c.id));
   -- Pending checkout data must not silently restore a deleted customer.
   update pending_checkouts set payload='{}'::jsonb,status=case when payment_intent is not null then 'refund_required' else status end,
     failure_reason='Account deletion requested' where status='pending' and (payload->>'customer_id'=c.id::text or lower(payload->>'email')=lower(c.email));
 end if;
 perform wake_notification_worker();
 return jsonb_build_object('ok',true,'cancelled_bookings',coalesce(count_cancelled,0),
 'note','Your account closure has been requested and personal contact details removed. Clinical records remain subject to the practice retention policy.');
end $$;
revoke all on function public.delete_my_account() from public,anon;
grant execute on function public.delete_my_account() to authenticated;

create or replace function public.export_my_data() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare cid uuid;
begin
 if auth.uid() is null then raise exception 'Not authenticated'; end if;
 select id into cid from customers where auth_user_id=auth.uid();
 return jsonb_build_object('exported_at',now(),'customer',(select to_jsonb(c)-'notes'-'clinical_retention_until' from customers c where id=cid),
 'bookings',(select coalesce(jsonb_agg(to_jsonb(b)-'cancellation_token'-'notes'-'practitioner_journal'),'[]'::jsonb) from bookings b where customer_id=cid),
 'packages',(select coalesce(jsonb_agg(to_jsonb(cp)),'[]'::jsonb) from customer_packages cp where customer_id=cid),
 'package_balances',(select coalesce(jsonb_agg(to_jsonb(b)),'[]'::jsonb) from customer_package_balances b where customer_package_id in(select id from customer_packages where customer_id=cid)));
end $$;
revoke all on function public.export_my_data() from public,anon;
grant execute on function public.export_my_data() to authenticated;

