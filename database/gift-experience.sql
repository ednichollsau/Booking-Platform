-- Additive release patch. Existing gift codes, purchases and booking history are unchanged.
alter table public.gift_orders add column if not exists checkout_draft jsonb;
alter table public.gift_orders add column if not exists recovery_token_hash text;
alter table public.notification_jobs add column if not exists provider_email_id text;
alter table public.notification_jobs add column if not exists provider_delivery_status text;
alter table public.notification_jobs add column if not exists delivery_checked_at timestamptz;
alter table public.notification_jobs add column if not exists delivery_check_error text;

-- A separate high-entropy bearer token is required; knowing the public checkout ID is insufficient.
-- Only unpaid drafts can be recovered, for 24 hours. No redemption codes are ever returned.
create or replace function public.gift_checkout_draft(p_id uuid,p_token text) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select o.checkout_draft from gift_orders o join pending_checkouts p on p.id=o.id
 where o.id=p_id and o.status='pending' and p.status='pending' and o.created_at>now()-interval '24 hours'
 and length(p_token)=64 and o.recovery_token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
$$;
revoke all on function public.gift_checkout_draft(uuid,text) from public;
grant execute on function public.gift_checkout_draft(uuid,text) to anon,authenticated,service_role;

create or replace function public.admin_gifts() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not is_admin() then raise exception 'Not authorized'; end if;
 return coalesce((select jsonb_agg(row_to_json(r)) from (
 select o.id,o.title,o.buyer_email,o.recipient_name,o.recipient_email,o.delivery_at,o.status,o.created_at,
 (select count(*) from gift_codes c where c.order_id=o.id and c.state='available') as remaining,
 (select count(*) from gift_codes c where c.order_id=o.id) as total,
 n.status as delivery_status,n.provider_delivery_status,n.delivery_check_error,
 receipt.status as receipt_status,receipt.provider_delivery_status as receipt_delivery_status
 from gift_orders o
 left join lateral (select j.status,j.provider_delivery_status,j.delivery_check_error from notification_jobs j
 where j.reference_id=o.id and (j.kind='gift' or j.kind like 'gift_resend_%') order by j.created_at desc limit 1) n on true
 left join lateral (select j.status,j.provider_delivery_status from notification_jobs j
 where j.reference_id=o.id and j.kind='gift_receipt' limit 1) receipt on true
 order by o.created_at desc limit 200) r),'[]'::jsonb);
end $$;
revoke all on function public.admin_gifts() from public,anon;
grant execute on function public.admin_gifts() to authenticated,service_role;
