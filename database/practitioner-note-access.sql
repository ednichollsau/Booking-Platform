-- Remove broad reads: owner RLS remains in force on the explicitly allowed columns.
revoke select on public.bookings,public.customers from public,anon,authenticated;
revoke select (notes,practitioner_journal) on public.bookings from public,anon,authenticated;
grant select (id,customer_id,service_id,customer_package_id,starts_at,ends_at,status,intake_response,cancellation_token,created_at,electro_acupuncture_consent,session_consent_ack_at,reminder_sent_at) on public.bookings to authenticated;
revoke select (notes,clinical_retention_until) on public.customers from public,anon,authenticated;
grant select (id,auth_user_id,email,first_name,last_name,phone,created_at,date_of_birth,gender,address,emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,general_consent_at,general_consent_version) on public.customers to authenticated;
