# Practitioner note access and admin MFA

Production rollout: 21 December 2026. Booking platform only. Automated encrypted backup transfers remain paused.

## Access model
Customers retain owner-only access to explicitly listed appointment/contact columns. Notes and practitioner journals are excluded at database column privilege level, including from self-service exports. Existing records are preserved. The practitioner dashboard reads the complete records through `admin_bookings` and `admin_customers`, which enforce `is_admin()` on the server. Customer cancellation links remain available.

## Enrollment
Open the practitioner dashboard, choose Security, then Set up authenticator. Back up the authenticator or register the setup on a second trusted device. Enter a valid code and select Verify and enable MFA. Before successful verification and activation, the existing admin sign-in continues working. After activation, password/email sign-in alone cannot access admin data or actions. The flag persists even if the factor is removed.

A successful setup is not an end-to-end sign-in test: keep the current session open and confirm a separate browser can sign in with password/email followed by the authenticator. Confirm notes and usual dashboard sections load before closing the original session.

## Recovery
Use a backed-up authenticator or another verified factor first. Do not remove the last working authenticator. There is intentionally no public email-only MFA bypass or self-service disable endpoint.

If all factors are lost, the verified Supabase project owner must confirm the practitioner's identity out of band, revoke existing sessions using Supabase Auth administration, remove the lost factors, and temporarily reset only that user's `app_private.admin_security.mfa_required` flag through privileged project administration. Then enroll and verify a replacement immediately. Do not remove the server checks, widen database grants, reset credentials in chat, or reuse the booking backup recovery key for login recovery.

## Release ordering / rollback
Apply `admin-security.sql` (additive), deploy compatible admin and customer pages, verify their source is live, then apply `practitioner-note-access.sql`. Do not roll the website back to an older client that uses SELECT * on customer/booking tables. Prefer fixing forward. Never reopen note reads as a rollback convenience.

## Verification
65 automated tests passed, including private-field denial, safe customer reads, cancellation-link preservation, account-export filtering, note saves, staged enrollment, AAL1 denial after activation, AAL2 access and administrator account-deletion protection. Isolated browser tests cover 390px/768px/1440px enrollment, bad code, next-login challenge and missing-factor recovery. Production column grants and anonymous REST requests were checked without retrieving patient records. Actual authenticator enrollment and subsequent sign-in must be completed by the practitioner.
