# Go-live runbook: Pronuvia → headless WooCommerce

Live par jaane ka tarteeb-waar kaam. Har qadam tick karte jayein. Tafseel ke liye `PHASES.md`.

---

## Staging: gray WP aur dashboard mein live (login2) ka data, live ko chhue baghair

Gray (`gray-elephant-251225.hostingersite.com`) live site ki **poori copy** banti hai (WP ki sab IDs live jaisi), aur dashboard ka Mongo `pronuvia` live ke data se bharta hai. Live par sirf ek **Export** chalta hai.

**A. Gray par tayyari (clone se pehle)**
- [ ] Hostinger File Manager → gray ki `wp-config.php` mein (`/* That's all, stop editing! */` se upar):
  ```php
  define( 'DISABLE_WP_CRON', true );
  define( 'PRONUVIA_GUARD_ALLOW', '<app ka domain, e.g. pronuvia-with-woo.vercel.app>' );
  ```
- [ ] `wordpress/pronuvia-staging-guard.php` → gray ki `wp-content/mu-plugins/` mein (folder na ho to banayein). Ye gray se koi email aur bahar ki koi request (Stripe, HubSpot, Jetpack, FedEx, WooCommerce Shipping…) nahi jane deta, siwaye app aur wordpress.org ke. **Live par kabhi nahi.**
- [ ] Gray par All-in-One WP Migration install (backup bada ho to Unlimited extension).

**B. Clone**
- [ ] Live → All-in-One WP Migration → Export → File. Advanced: spam comments, post revisions, cache chhod dein; "Do not export must-use plugins" tick. Download; phir live par **Backups** se wo file **delete** (is mein sab ke password hashes hain).
- [ ] Gray → All-in-One WP Migration → Import → wo file. Gray ka saara data badal jata hai.
- [ ] Gray mein **live ke admin login** se login → upar laal "Staging guard active" notice dikhe (na dikhe to ruk jayein).
- [ ] Gray par deactivate: MLM Plugin, WooCommerce Stripe Gateway, WooPayments, WP Fusion Lite, Jetpack, WooCommerce Shipping, FedEx plugin, WP Mail SMTP, Better Notifications for WP, Popup Maker.
- [ ] WooCommerce → Settings → Emails: customer emails band. → Advanced → Webhooks: live ke purane webhooks **Disabled**.

**C. Gray ko app se jorna**
- [ ] Gray par nayi REST key (Read/Write) → `.env` aur Vercel mein `WOO_CONSUMER_KEY` / `WOO_CONSUMER_SECRET`.
- [ ] Hamare plugins upload + activate: Customer Accounts 1.2.0, Commissions, Order Number, Shipped Status, SSO.
- [ ] Admin login → `POST /api/woo/setup-webhooks`.

**D. Data (gray se padhna, live se nahi)**
- [ ] Gray par `pronuvia-data-inspector.zip` (1.1.0) activate → key → `node D:/claude-tmp/e2e/inspect-old-site.mjs https://gray-elephant-251225.hostingersite.com <key>` → plugin delete.
- [ ] Vercel ka `DATABASE_URL` = `.env` wala database (`pronuvia`) — confirm.
- [ ] Backup: `DBURL=<url> node D:/claude-tmp/e2e/backup-db.mjs` (wapas: `restore-db.mjs <folder> --db=pronuvia --yes`).
- [ ] `tsx --conditions=react-server --env-file=.env scripts/import-old-site.mts --db=pronuvia --wipe-test --woo-review-meta --dry`, phir bina `--dry`.
- [ ] Tracking (import us ko nahi uthata): `tsx --conditions=react-server --env-file=.env scripts/import-old-tracking.mts --db=pronuvia --dry`, phir bina `--dry`. Labels "notified" mark hote hain, is liye purane orders par koi "shipped" email nahi jati.
- [ ] `tsx --conditions=react-server --env-file=.env scripts/woo-sync-customers.mts --dry`, phir bina `--dry`.
- [ ] `D:/claude-tmp/old-site/passwords.json` delete.

---

## 0. Live se pehle zaroori code kaam

- [x] **Saare order kaam WP admin se** (commission-work): Pronuvia admin mein order sirf dekhne ke liye (details, tracking, notes, commission, print). Status, refund, notes, emails, commission approve / reject / refund → WooCommerce order page
  - WP admin se card order ka refund → Pronuvia khud Stripe refund karta hai (ek hi dafa: idempotency key + Stripe refund ke metadata se)
  - Hifazatein: webhook band ho to cron khud ON kare + alert; `refreshRecentWooOrders` 7 din; Stripe refund fail → "Stripe refund pending" order page par, roz cron retry, pehli dafa alert
  - [ ] Abhi baqi: Stripe **dashboard** se kiye refunds (Stripe webhook `charge.refunded`) Pronuvia + Woo mein nahi aate: card refund **sirf WP admin se** karein
  - Woo mein refund karte waqt "Refund manually" use karein (Woo ka Stripe plugin nahi hai; paisa Pronuvia bhejta hai)
- [ ] `OrderRefund.stripeRefundError` naya field: koi index nahi chahiye
- [ ] Har phase ki "Aap ka apna test" wali line `PHASES.md` mein tick

## 1. WordPress / WooCommerce (live site)

- [ ] WooCommerce → Settings → General: **store ka poora address**, currency **USD**
- [ ] Products, variations, SKU, prices, stock, categories (staging jaise)
- [ ] Shipping zones + methods (New York, Rest of US, FedEx 2Day, Canada / Mexico, Rest of World). FedEx 2Day ke naam mein "FedEx 2Day" ya "fedex 2 day(s)" ho
- [ ] **WooCommerce Shipping**: account connect, **payment card**, **box sizes**, origin address
- [ ] Coupons (admin Coupons page se ya WP admin → Marketing → Coupons)
- [ ] Tax: sirf jahan lagana ho, rates banayein (abhi koi nahi)
- [ ] **Emails faisla** (WooCommerce → Settings → Emails): mashwara: New order, Processing order, Completed order, Refunded order, Customer note **band** (hamari emails Next.js se jati hain)
- [ ] **WP mein Stripe plugin nahi** (payment Next.js mein hai)
- [ ] REST API key (WooCommerce → Settings → Advanced → REST API): Read/Write, ek admin user ke naam
- [ ] HPOS ON (order links `admin.php?page=wc-orders&action=edit&id=` isi par chalte hain)
- [ ] Purana "product update" webhook (khaali delivery URL) hata dein
- [ ] **Patient email = WP billing email** ("Patient's Email address"): pehle WP → WooCommerce → Settings → Emails mein customer emails **band** (Processing order, Completed order, Refunded order, Customer note…), warna patient ko WP ki emails bhi jayengi. Phir purane orders: `tsx --conditions=react-server --env-file=.env scripts/woo-patient-email.mts --dry`, phir bina `--dry`
- [ ] **Pronuvia Customer Accounts plugin** (rep / doctor ke WP account ka role purane **mlm_sales_rep / doctor** aur username = Pronuvia Login ID): Plugins → Upload `wordpress/pronuvia-customers.zip` → Activate (activate par maujooda accounts ka role aur username theek ho jata hai). Phir `tsx --conditions=react-server --env-file=.env scripts/woo-sync-customers.mts --dry`, phir bina `--dry`
- [ ] **Pronuvia Shipped Status plugin** (WooCommerce mein "Shipped" status; Pronuvia ka Shipped ab WP mein bhi Shipped): **code deploy se pehle** Plugins → Upload `wordpress/pronuvia-shipped-status.zip` → Activate. Phir deploy, phir purane orders: `tsx --conditions=react-server --env-file=.env scripts/woo-shipped-status.mts --dry`, phir bina `--dry`
- [ ] **Pronuvia Order Number plugin** (WP par order number Pronuvia wala, e.g. 13045, Woo ID 570 ki jagah; Orders search mein bhi): Plugins → Add New → Upload `wordpress/pronuvia-order-number.zip` → Activate. Order ID (URL ka `id=570`) nahi badalta
- [ ] **Pronuvia Commissions plugin 1.6.2** (order page par doctor / rep commission Approve / Reject / Modify / Refund commission): Plugins → Add New → Upload `wordpress/pronuvia-commissions.zip` → Activate (purana ho to "Replace current with uploaded"). Faisla order webhook se Pronuvia mein aata hai; sirf approved commission payout mein jati hai
  - **1.2.0**: commission Commission Payout mein payout approve hone tak WP par badli ja sakti hai (Approve / Reject / Modify jitni dafa, wallet farq ke saath). Payout approve → wo row lock, sirf Refund commission
  - Is release ke deploy par **pehle** backfill chalayein (purane, pehle se pay hue orders lock ho jayein), **phir** plugin 1.2.0 upload:
    `tsx --conditions=react-server --env-file=.env scripts/backfill-commission-paid-out.mts --dry` (list dekhein), phir bina `--dry`
  - **1.3.0**: buttons status ke hisaab se (pending: Approve / Reject / Modify, approved: Reject, rejected: Approve / Modify); Modify sirf raqam badalta hai
  - **1.4.0**: har action order ki commission history mein (order pages par "Commission History" table). Deploy ke baad:
    - Mongo index: `db.CommissionEvent.createIndex({ key: 1 }, { unique: true, name: "CommissionEvent_key_key" })` aur `db.CommissionEvent.createIndex({ orderId: 1, createdAt: 1 })`
    - purane orders ki history: `tsx --conditions=react-server --env-file=.env scripts/backfill-commission-history.mts --dry`, phir bina `--dry` (dobara chalana safe hai)
  - **1.5.0**: WP par order refund (partial / full) → commission refund wale hisse ke barabar khud kat-ti hai, har stage par (payout ke baad wallet minus); WP box mein "−$X order refunded" aur history mein "Order refunded — commission cut"
- [ ] **Pronuvia SSO plugin** (dashboard se WP admin bina password): Plugins → Add New → Upload `wordpress/pronuvia-sso.zip` → Activate; `wp-config.php` mein `define( 'PRONUVIA_SSO_SECRET', '<WOO_SSO_SECRET wali value>' );`. Pronuvia admin aur WP admin user ka email ek hi ho (warna `define( 'PRONUVIA_SSO_USER', '<WP username>' );`). **1.1.0 se:** doctor / Medical Rep login2 par login karein (wp-login, MLM login form ya My Account) to WordPress password check kar ke unhein nayi site par signed-in bhej deta hai; Account Manager aur My Account bhi wahin bhejte hain. Ye tab chalta hai jab `PRONUVIA_APP_URL` bhi set ho (Applications plugin wala). Staff aur approval ke intezar wale doctor WordPress mein hi rehte hain. Link `https://login2.pronuvia.com/?pronuvia_portal=1` hamesha nayi site par le jata hai.
- [ ] **Pronuvia Store Access plugin** (login2 ka snippet "Hide product data feed from logged-out visitors" Store API ko 401 deta hai; ye sirf hamare server ki key wali request ko chhoot deta hai, warna checkout par shipping / total nahi aayega): Plugins → Upload `wordpress/pronuvia-store-access.zip` → Activate; `wp-config.php` mein `define( 'PRONUVIA_STORE_API_KEY', '<WOO_STORE_API_KEY wali value>' );` (value: `D:\claude-tmp\store-api-key.txt`). Check: login2 par test cart se shipping options aayen
- [ ] **Pronuvia Card Refunds plugin 1.2.0 (zaroori, code deploy se pehle)** (WooCommerce order par "Refund … via Stripe" = card par paisa wapas, portal Stripe se karta hai aur order note likhta hai; "Refund … manually" = sirf record, card ko nahi chhoota, login2 jaisa. 1.2.0: saare products refund hon aur shipping rakhi ho to portal Woo order ko "Refunded" karta hai, aur plugin WooCommerce ko baqi shipping khud refund karne se rokta hai): Plugins → Upload `wordpress/pronuvia-card-refunds.zip` → Activate. Payments mein "Stripe" (pronuvia_stripe) band hi rahe. Is ke baghair nayi site ke orders ka card refund WP se nahi hoga, aur purane 1.1.0 ke saath WooCommerce rakhi hui shipping bhi refund kar dega. Phir purane orders: `tsx --conditions=react-server --env-file=.env scripts/woo-refunded-status.mts` (sirf list), phir `--apply`
- [ ] **Pronuvia Mail plugin** (nayi site ki saari emails login2 ke `wp_mail` / WP Mail SMTP se, `info@pronuvia.com`): Plugins → Upload `wordpress/pronuvia-mail.zip` → Activate; `wp-config.php` mein `define( 'PRONUVIA_MAIL_KEY', '<WP_MAIL_KEY wali value>' );` (value: `D:\claude-tmp\wp-mail-key.txt`, login2 ke liye naya bana lein). Check: admin → Email Logs mein provider "wordpress", status SENT
- [ ] **Pronuvia Applications plugin** (Speed to Lead WordPress mein hi kaam karta rahe: sign-up Account Manager → New Applications mein aata hai; wahan ka password, referral code, commission rates aur "Enable Account" nayi site par chalte hain; MLM plugin naye orders par commission nahi banata, us ki "Your account has been approved" email nahi jati (WordPress 5.7+), aur Account Manager ke commission / payout pages (Commissions, Payouts History, Summary, Order Summary, Summary Payout, Top Earning Report) band ho kar nayi site ka link dikhate hain; nayi site bhi doctor ko apni approval email nahi bhejti, Speed to Lead bhejta hai, rep ki email jati hai): **MLM Plugin ON rahe.** Plugins → Upload `wordpress/pronuvia-applications.zip` → Activate; `wp-config.php` mein `define( 'PRONUVIA_APPLICATIONS_KEY', '<WP_APPLICATIONS_KEY wali value>' );` aur `define( 'PRONUVIA_APP_URL', 'https://<live-domain>' );`. **Key sirf switch wale din dalein:** key lagte hi MLM plugin naye orders par commission banana band kar deta hai. Is se pehle reps ke Woo customers sync hon (referral code isi se rep pehchanta hai). Check: test sign-up → New Applications → Enable → nayi site par login
- [ ] **Emails ek hi dafa:** client ko di hui list ke mutabiq WooCommerce → Settings → Emails mein duplicate emails band (nayi site wali ya WooCommerce wali, ek). "New order" ka recipient `sales2.pronuvia@gmail.com` (login2 jaisa); MLM plugin ON rahega (Speed to Lead), us ki commission email alag se dekhni hai
- [ ] **Shipping:** client ke 25 Nov ke US options (USPS Priority, FedEx Express Saver, FedEx 2Day + snippet #17) login2 par pehle se hain; kuch na badlein (FedEx plugin nazuk hai)
- [ ] Optional (WP developer): hamara order number WP admin mein (Sequential Order Numbers / snippet), "Shipped" status, coupon par "Kis ke liye" field

## 2. Vercel environment (Production)

| Variable | Value |
|---|---|
| `DATABASE_URL` | live MongoDB |
| `SESSION_SECRET`, `ADMIN_SETUP_TOKEN` | live |
| `NEXT_PUBLIC_APP_URL` | `https://<live-domain>` |
| `WOO_URL`, `WOO_CONSUMER_KEY`, `WOO_CONSUMER_SECRET` | live WP + REST key |
| `WOO_WEBHOOK_SECRET` | naya lamba random secret (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | **live** keys (`sk_live_`, `pk_live_`) |
| `CRON_SECRET` | random |
| `SPEED_TO_LEAD_API_KEY` | random, kam az kam 32 characters; client ke CRM ki read-only API ki key (`docs/SPEED-TO-LEAD-API.md`) |
| `WOO_STORE_API_KEY` | wahi jo login2 ke `wp-config.php` ke `PRONUVIA_STORE_API_KEY` mein (`D:\claude-tmp\store-api-key.txt`) |
| `PAYOUTS_LOCKED` | `1` jab tak client Needs review aur payouts check na kar le; `PAYOUTS_TEST_ACCOUNTS` aur `EMAIL_ALLOWLIST` **khaali** (production) |
| `WOO_SSO_SECRET` | random (kam az kam 32 characters), wahi jo `wp-config.php` ke `PRONUVIA_SSO_SECRET` mein (khaali ho to WP links password maangenge, aur login2 par login karne wale doctors / reps nayi site par signed-in nahi pahunchenge) |
| `WP_APPLICATIONS_KEY` | random, kam az kam 32 characters, wahi jo `wp-config.php` ke `PRONUVIA_APPLICATIONS_KEY` mein; khaali = doctors ka WordPress se mel band (pehle jaisa) |
| `WP_MAIL_KEY` | wahi jo login2 ke `wp-config.php` ke `PRONUVIA_MAIL_KEY` mein: set ho to **har email WordPress (WP Mail SMTP) se**, SendGrid / SMTP istemal nahi hote |
| `SMTP_FROM` | live (From jo WordPress ko diya jata hai). Reply-To env se nahi aata: hamesha `info@pronuvia.com` (`lib/contact.ts`), `MAIL_REPLY_TO` ab istemal nahi hota. `SENDGRID_API_KEY` / `SMTP_*` khaali (client SendGrid nahi chahta) |
| `PAYOUT_TIMEZONE` | jaise abhi |
| `CLOUDINARY_*` | jaise abhi |

Hata sakte hain (code ab nahi padhta): `FEDEX_*`, `UPS_*`, `USPS_*`, `SHIP_FROM_*`.

## 3. Database

- [ ] Live MongoDB ka **backup** (mongodump / Atlas snapshot)
- [ ] `npx prisma generate` build mein chalta hai (`npm run build`)
- [ ] Do unique index haath se (Prisma Mongo par nahi banata), live DB par ek baar:
  ```js
  db.WooLabel.createIndex({ orderId: 1, labelId: 1 }, { unique: true, name: "WooLabel_orderId_labelId_key" })
  db.OrderRefund.createIndex({ wooRefundId: 1 }, { unique: true, name: "OrderRefund_wooRefundId_key", partialFilterExpression: { wooRefundId: { $type: "number" } } })
  ```
- [ ] Reps / approved physicians ke Woo customers: `POST /api/woo/sync-customers?dryRun=1`, phir bina `dryRun` (admin login ke saath)
- [ ] Purane orders (Phase 6 se pehle) Mongo mein hi rahenge, read-only (Woo link ke bina dikhte hain)

## 4. Deploy (cutover)

1. [ ] Order lena thodi der band (maintenance notice / sirf admin)
2. [ ] `develop` → `main` merge, Vercel production deploy
3. [ ] Admin login → `POST /api/woo/setup-webhooks` → Order updated + Product updated / created / deleted webhooks live URL par (jawab mein list)
4. [ ] `GET /api/woo/health` → ok, currency USD
5. [ ] Bahar ki cron (jaise cron-job.org) har 15 minute: `GET /api/cron/woo-order-sync` header `Authorization: Bearer <CRON_SECRET>` (Vercel Hobby cron din mein ek baar)
6. [ ] Pehla chhota **asli** order (card): Stripe, Woo, Pronuvia teeno mein total match; Woo order link; confirmation email
7. [ ] Us order ka label WP admin se → Pronuvia par tracking + patient email
8. [ ] Ordering dobara khol dein

## 5. Rollback

- Pichla Vercel deployment "Promote to Production" (Vercel → Deployments)
- Purana code Woo ke bina chalta hai: naye orders sirf Mongo mein jayenge. Woo mein bane orders WP admin mein rahenge.
- DB backup se restore sirf data kharab hone par

## 6. Monitoring (pehle 48 ghante, phir roz)

- [ ] `GET /api/woo/reconcile?days=2` (admin): total / status / refunded farq, Woo tak na pahunche orders, webhooks ka haal. Khaali `issues` = sab theek
- [ ] `sales1.pronuvia@gmail.com` par alerts: "could not be sent to WooCommerce", "total differs", "coupon not applied", "Stripe refund failed, will retry", "no card payment to refund", "WooCommerce order webhook was off"
- [ ] Admin → Email Logs: FAILED emails
- [ ] Woo → Settings → Advanced → Webhooks: status **Active** (Woo lagataar failures par band kar deta hai)
- [ ] Stripe dashboard: payments / refunds Pronuvia se milte hain
