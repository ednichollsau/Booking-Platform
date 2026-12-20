-- Additive: retain the existing transactional queue and its retry/idempotency rules.
create table public.admin_notification_reads (
 job_id uuid primary key references public.notification_jobs(id) on delete cascade,
 read_at timestamptz not null default now()
);
alter table public.admin_notification_reads enable row level security;
revoke all on public.admin_notification_reads from public,anon,authenticated;
grant select,insert on public.admin_notification_reads to authenticated;
grant all on public.admin_notification_reads to service_role;
create policy "admin read notification markers" on public.admin_notification_reads for select to authenticated using ((select public.is_admin()));
create policy "admin mark notifications read" on public.admin_notification_reads for insert to authenticated with check ((select public.is_admin()));

-- Patient receipt jobs exist only after successful payment/activation. Mirroring here
-- avoids changing payment fulfilment and preserves one admin email per event.
create function public.queue_practitioner_purchase_notice() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.audience='patient' and new.kind in ('gift_receipt','package','reschedule') then
  insert into notification_jobs(kind,reference_id,audience)
  values(case when new.kind='gift_receipt' then 'gift_purchase' else new.kind end,new.reference_id,'admin')
  on conflict(kind,reference_id,audience) do nothing;
 end if;
 return new;
end $$;
revoke all on function public.queue_practitioner_purchase_notice() from public,anon,authenticated;
create trigger practitioner_purchase_notice after insert on public.notification_jobs
for each row execute function public.queue_practitioner_purchase_notice();

create function public.admin_notifications(p_limit integer default 50,p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 if not public.is_admin() then raise exception 'Not authorized'; end if;
 if p_limit not between 1 and 100 or p_offset not between 0 and 10000 or p_limit is null or p_offset is null then raise exception 'Invalid page'; end if;
 select jsonb_build_object(
  'unread',(select count(*) from notification_jobs j left join admin_notification_reads r on r.job_id=j.id where j.audience='patient' and j.kind in ('booking','cancellation','reschedule','package','gift_receipt') and r.job_id is null),
  'items',coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc,n.id desc),'[]'::jsonb)) into result
 from (
  select j.id,j.kind,j.created_at,r.read_at,
   case when j.kind='gift_receipt' then g.title when j.kind='package' then coalesce(cp.custom_name,p.name,'Package') else s.name end as title,
   case when j.kind='gift_receipt' then g.sender_name else concat_ws(' ',c.first_name,c.last_name) end as person,
   case when j.kind='gift_receipt' then checkout.expected_amount when j.kind='package' then cp.amount_paid_pence end as amount_pence,
   case when j.kind='reschedule' then tc.new_starts_at else b.starts_at end as appointment_at,
   tc.old_starts_at,
   case when j.kind='gift_receipt' then 'gifts' when j.kind='package' then 'customers' else 'upcoming' end as destination
  from notification_jobs j
  left join admin_notification_reads r on r.job_id=j.id
  left join booking_time_changes tc on j.kind='reschedule' and tc.id=j.reference_id
  left join bookings b on b.id=case when j.kind='reschedule' then tc.booking_id when j.kind in ('booking','cancellation') then j.reference_id end
  left join customer_packages cp on j.kind='package' and cp.id=j.reference_id
  left join customers c on c.id=coalesce(b.customer_id,cp.customer_id)
  left join services s on s.id=b.service_id
  left join packages p on p.id=cp.package_id
  left join gift_orders g on j.kind='gift_receipt' and g.id=j.reference_id
  left join pending_checkouts checkout on checkout.id=g.id
  where j.audience='patient' and j.kind in ('booking','cancellation','reschedule','package','gift_receipt')
  order by j.created_at desc,j.id desc limit p_limit offset p_offset
 ) n;
 return result;
end $$;
revoke all on function public.admin_notifications(integer,integer) from public,anon;
grant execute on function public.admin_notifications(integer,integer) to authenticated;

create function public.admin_mark_notifications_read(p_ids uuid[]) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if not public.is_admin() then raise exception 'Not authorized'; end if;
 if coalesce(cardinality(p_ids),0)>100 then raise exception 'Too many notifications'; end if;
 insert into admin_notification_reads(job_id)
 select id from notification_jobs where id=any(p_ids) and audience='patient' and kind in ('booking','cancellation','reschedule','package','gift_receipt')
 on conflict(job_id) do nothing;
end $$;
revoke all on function public.admin_mark_notifications_read(uuid[]) from public,anon;
grant execute on function public.admin_mark_notifications_read(uuid[]) to authenticated;
