# Treatment gifts — feature branch

Released to the existing booking platform on 11 December 2026. Source merged to main; the replacement website is unchanged.

## Review the screens

Run `node scripts/build.mjs`, then `python3 -m http.server 8791 --bind 127.0.0.1 --directory dist`.
Open http://127.0.0.1:8791/gifts.html?preview=1 . The preview navigation includes selection, personalisation, review, purchase confirmation, recipient gift/print design, redemption, booking confirmation and admin overview. Preview mode uses fictitious names/codes and never calls the booking database, Stripe or email service. Google Fonts is its only external asset request. The live booking form embeds the same redemption component used in the preview.

For the redemption demo, use `DEMO-12345678-EXAMPLE-ONLY`; `wrong` and `used` demonstrate failures. Screenshots are in `review/gifts/`. The admin and email previews illustrate layout; real admin uses the existing dashboard shell and email clients use email-safe fonts. Printing the received email is supported by the email client's print command.

## Implemented

- Live catalogue prices for individual treatments and all active packages; quantity 1–20 for individual treatments.
- Buyer/recipient details, escaped personal message, immediate or scheduled email delivery, optional delivery to the buyer for printing.
- Server-calculated price and immutable package-content snapshot at checkout; recipient details and gift message stay out of Stripe metadata.
- Stripe's verified paid event issues one random bearer code per treatment, once. No expiry column or account ownership restriction on gifts.
- Atomic code redemption and booking; slot failure rolls everything back. Request IDs make retries idempotent even after cancellation. Private code and redemption tables are protected by RLS and grants.
- The payment step expands “Gift card?”; validation displays exactly “Gift applied”. Confirmation consumes the code. Both returning-patient and new-patient booking paths are wired.
- Cancellation at least 24 hours before appointment restores the code; late cancellation does not. Rescheduling keeps the same credit and changing treatment/customer requires cancellation and rebooking.
- Recipient delivery and buyer confirmation use the existing notification queue. Delayed delivery gets a fresh retry window on its first attempt.
- Admin gift overview, confirmed-delivery resend and cancellation of an unused gift. Cancellation disables codes; refunds remain a separate Stripe operation and the admin explicitly states this.

## Verification

43 automated tests pass, including existing booking/payment/admin regression checks and gift lifecycle, payment amounts, duplicate webhook/request handling, sharing, failed booking rollback, no expiry, early/late cancellation, private-table access, escaped email content and Stripe metadata isolation. PGlite tests run against an isolated local database, not patient records. These are single-engine tests, not a multi-connection concurrency stress test. Stripe and Resend are mocked.

Browser: walked through mixed-package purchase preview and successful redemption; checked treatment-mismatch error and exact confirmation wording. Captured mobile screens at 390px; no document horizontal overflow. Syntax checks and production static build pass.

## Future release / extended verification checklist

1. Review the previews with Ed. Keep production untouched until approved.
2. Apply `database/gifts.sql` once to an isolated staging database containing the existing migrations (including admin tools). Do not rerun the function rename. Compare production migration history before release.
3. Configure the staging frontend and Edge Functions against that staging database and Stripe test keys. Currently `gift-config.mjs` mirrors the existing public production connection; preview=1 avoids it. The checkout handler deliberately only accepts the production return origin; configure an explicit staging allowlist for real test-mode checkout. Do not relax it to arbitrary origins.
4. Test real Stripe test-mode checkout → signed webhook → codes → recipient email, including delayed delivery, duplicate concurrent redemption, rescheduling and refund/cancellation handling. Use designated test inboxes, never real patient details.
5. Add the three gift tables to the encrypted export/restore procedure before re-enabling backups; the backup automation remains paused at Ed's request. No export was attempted for this feature.
6. After approval, apply the reviewed migration first, deploy the checkout and shared notification worker changes together with the webhook wrapper's database migration, then release the frontend. Database functions retain the existing booking and package checkout implementation. No Stripe dashboard endpoint change is required for the existing completed/async-paid event subscriptions, but verify the actual subscriptions in test mode.

The initial development phase used isolated tests. The release below was subsequently authorised; no real card payment or recipient gift email was sent during verification.

## Release checks — 11 December 2026

Authorised target: existing `booking-platform` Vercel project, `book.ednicholls.com`, and its practitioner dashboard. The replacement Cloudflare/Sanity site is excluded.

Rebased onto current production source b29c22b to retain mobile date-picker improvements. Compared all five deployed Edge Function bundles with origin/main: identical before this release. Added top-level navigation for the Squarespace iframe gift link and Stripe checkout; gift payment labels and treatment history in the practitioner dashboard; scheduled-email retry/overdue handling; signed-in consent timestamp. All 43 isolated tests pass; inline scripts parse and the static build passes. No real card payment or recipient email was sent by these checks.

## Production release result

- Existing Vercel project `booking-platform`, live domain `book.ednicholls.com`, including `/admin`; gift page `/gifts.html`.
- GitHub release ea40ac6 built successfully as production deployment dpl_786Gikk5XTmz5oXFs81U8rJqcktP. A visible gift button is also provided within the embedded booking content, below the main heading, to avoid the Squarespace fixed header.
- Applied migration `treatment_gifts_and_practitioner_dashboard`. Four Edge Functions updated: checkout v17, reminders v12, booking email v14, cancellation email v4. Existing signed Stripe webhook is unchanged.
- Actual database quote, fulfilment, duplicate, code validation and delivery-schedule assertions passed inside a rolled-back transaction. No test codes or queued emails persisted.
- Public API returned 401 for all three private gift tables and the admin gifts endpoint. An invalid gift returns the intended safe message.
- Live Stripe checkout creation returned 200 and a checkout.stripe.com URL with fictitious details. No charge was attempted. The unpaid test database row was removed.
- Browser confirmed the current Squarespace booking iframe points to the updated platform and the live gift catalogue loads correct prices and packages. Practitioner UI assets and admin-only data access are verified; this browser is signed out of the practitioner dashboard, so a signed-in visual check remains unperformed.
- Actual paid Stripe webhook-to-recipient-inbox delivery remains untested end to end; provider interactions were mocked in isolated tests. No claim of a completed real gift purchase is made.
- Backup automation remains paused. Cloudflare/Sanity replacement website and its code were not modified.
