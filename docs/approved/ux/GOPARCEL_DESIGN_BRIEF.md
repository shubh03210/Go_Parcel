# GoParcel — UI/UX Design Brief

| Item | Value |
|---|---|
| Document | GoParcel UI/UX Design Brief (brand, visual language, design tokens, components, screen guidance) |
| Version | **1.2 — APPROVED** by the product owner on 11 December 2026 with the P1-20 pull request: `danger-text` token, because `danger` on `danger-light` fails AA (§4.1, §4.3, §10.2). v1.1 and v1.0 archived unchanged in `docs/archive/ux/` |
| Date | 11 December 2026 |
| Product owner | Shubham |
| Builds on | `GOPARCEL_MASTER_PRD.md` v2.4 · `GOPARCEL_ARCHITECTURE.md` v1.2 · `GOPARCEL_TECHNICAL_REQUIREMENTS.md` v1.1 · `GOPARCEL_APP_FLOW.md` v1.1 (approved together with this one, in `docs/approved/`) |
| Visual reference | `github.com/shubh03210/Go-Parcel` — **UI layer only** (see §16) |
| Logo | `assets/brand/goparcel-logo.png` (1920 × 1920 PNG, transparent background) |
| Status | Approved. In force from `docs/approved/ux/` (see `docs/README.md`). |

## 0. Scope and precedence

This brief decides **how GoParcel looks and feels**. It is deliberately separate from the App Flow:

| Document | Answers | Contents |
|---|---|---|
| **App Flow** (`docs/approved/ux/GOPARCEL_APP_FLOW.md`) | *Where does it go and when?* | Navigation, user journeys, what happens on every button, which page opens, phase mapping |
| **This Design Brief** | *What does it look like?* | Look and feel, colour palette, typography, component styles, rough view of each screen |

Nothing in this brief defines navigation, button destinations, journeys, rules or phases; where a screen is named, the App Flow is the reference for its behaviour.

- Precedence: PRD → Architecture → TRD → App Flow → **this brief**. If this brief seems to change a flow, a rule or a technology, it is wrong and the higher document wins.
- Technology is fixed by the TRD: Tailwind CSS, Radix primitives as owned shadcn-style components, `lucide-react` icons, light theme only for the pilot (TD-08), English and Hindi (`next-intl`), WCAG 2.1 AA, JavaScript budget ≤ 170 KB on handover and recipient pages (TD-13).
- The role is always **"Travel Partner"** in the interface (PD-41).

---

## 1. Who we design for

| Person | Context that shapes the design |
|---|---|
| **Sender — the primary customer** (PD-41) | Wants certainty: price, who carries the parcel, where it is, what happens if something goes wrong. Often on a mid-range Android phone. May be older and less app-confident. |
| **Travel Partner** | Uses the app on a moving train, a bus or a parked car; one hand; poor network; bright sunlight; short station halts. Needs big, unmistakable actions and clear earnings. |
| **Recipient** | No account; opens a WhatsApp link once; may be unfamiliar with apps. Needs one simple page. |
| **Staff** | Desktop, long sessions, dense queues; needs speed, clarity of evidence and safe commands. |

Constraints: 320 px minimum width; 4G; low-end Android Chrome and iOS Safari (PRD §5.1); Hindi text runs ~30 % longer than English.

---

## 2. Design principles

1. **Sender first, trust visible.** Price, Travel Partner identity (first name, initial, KYC badge, rating), and the parcel's status are always one glance away. Money is never ambiguous.
2. **Handover is the hero moment.** Pickup and delivery screens get the largest type, the biggest buttons and the highest contrast in the product. Everything else is calmer.
3. **One primary action per screen.** One teal primary button; everything else is secondary, outline or a link.
4. **Honest states.** Every waiting, pending-sync, offline, paused or failed state has its own clear visual and plain words (App Flow §2.2, PRD §5.7). Never a blank screen, never a fake success.
5. **Privacy by design.** Codes are hidden until tapped; personal data is masked; nothing sensitive in large type except the handover code on purpose.
6. **Light and fast.** No map SDK, no heavy imagery, no decorative animation on critical screens; system-friendly fonts and SVG icons.
7. **Same look everywhere.** Sender and Travel Partner use one visual system; the role tab changes the content, not the style.

---

## 3. Brand

### 3.1 Logo

The mark is an open parcel box (teal) wrapped by an upward orbit arrow (amber) with three speed lines, above the wordmark **Go**(teal) **Parcel**(slate), with the line "Connect People · Earn Together".

| Rule | Specification |
|---|---|
| Master file | `assets/brand/goparcel-logo.png` (transparent PNG, 1920 × 1920, 810 KB). **Never ship this file to the web as-is.** |
| Versions to produce in the design pass | (a) **Full lockup** (mark + wordmark + line) for splash, login, landing; (b) **Horizontal lockup** (mark left, wordmark right, no line) for the header; (c) **Mark only** for favicon, app icon, small spaces; (d) **One-colour** (all teal, and all white for dark/teal backgrounds). Each as **SVG** (vector redraw of the mark; the current artwork has 3-D shading that does not scale down) plus optimised PNG/WebP. |
| Clear space | At least the height of the "G" on every side |
| Minimum size | Full lockup 160 px wide; horizontal lockup 112 px wide (header 40–44 px tall, as the reference); mark only 24 px |
| Backgrounds | Light surfaces (`bg`, `surface`) for the colour logo; teal or dark backgrounds only with the one-colour white version |
| Do not | Recolour, stretch, add shadows/outlines, rotate, put the colour logo on photos or on amber, or separate the line from the full lockup and set it in another font |
| Favicon / PWA | Mark only: 32 × 32 and 16 × 16 ICO/PNG, 180 × 180 Apple touch icon, 192 × 192 and 512 × 512 PWA icons plus a 512 × 512 **maskable** version with safe padding; theme colour `#00605B` |

### 3.2 Taglines

| Use | Line |
|---|---|
| Product promise (landing, login, app-store) | **"Send it with someone already going there."** (PRD) |
| Logo line (part of the full lockup only) | "Connect People · Earn Together" |
| Travel Partner invitation | "You're already going there. Earn on the way." |

### 3.3 Voice and tone

- **Plain, warm, exact.** Short sentences, no jargon ("KYC" becomes "Verify your identity"). "Dues" stays as the short label used in App Flow banners and buttons ("Pay dues"), and is explained once on `/money/dues` as "the amount you owe GoParcel". Final wording lives in the copy file (DD-6).
- **Money and time are always concrete:** "₹164.60 reaches your bank by 29 Nov", "Pay within 14:32".
- **Never blame;** explain what happened and the next step (App Flow §9 messages).
- **Hindi copy is written, not machine-translated,** and reviewed by a native speaker (PRD §5.8).
- **Safety lines are fixed text:** "Never share your code by phone."

---

## 4. Colour

### 4.1 Tokens (light theme, TD-08)

Brand and neutrals are taken from the reference UI; semantic text colours are darkened where the reference fails WCAG AA (§4.3).

| Token | Hex | Use |
|---|---|---|
| `primary` | `#00605B` | Primary buttons, active nav, links, focus ring, key icons |
| `primary-dark` | `#004A46` | Primary hover/pressed |
| `primary-light` | `#D5EFED` | Selected tab background, secondary button, icon tiles, info banners |
| `accent` | `#F2A51A` | Brand amber (from the logo arrow): highlights, the hero card's arrow, rating stars, progress accents. **Never text on white.** |
| `dark` | `#0F172A` | Main text, headings |
| `muted` | `#64748B` | Secondary text, captions, inactive nav |
| `bg` | `#F8FAFC` | Page background |
| `surface` | `#FFFFFF` | Cards, inputs, sheets |
| `border` | `#E2E8F0` | Card and input borders, dividers |
| `success` | `#16A34A` | Success **fills and icons** only |
| `success-text` | `#15803D` | Success **text** (badges, banners) |
| `success-light` | `#DCFCE7` | Success badge/banner background |
| `warning` | `#E88900` | Warning **fills and icons** only |
| `warning-text` | `#B45309` | Warning **text** |
| `warning-light` | `#FEF3C7` | Warning badge/banner background |
| `danger` | `#DC2626` | Errors, destructive buttons, error text |
| `danger-text` | `#B91C1C` | Error **text** on `danger-light` (banners, badges) |
| `danger-light` | `#FEF2F2` | Error banner background |
| `info-text` | `#00605B` | Info text (= primary) on `primary-light` |

Simulation banner (Stage A): `dark` background, white text, amber left stripe — impossible to miss, impossible to confuse with a real alert.

### 4.2 Gradients and shadows

- One gradient only: the **hero action card** (`primary` → `#115E59`, 135°), white text, as in the reference home screens.
- Shadows: `sm` on cards; `md` on hover/raised; `xl` on dialogs; primary buttons carry a soft teal shadow (`primary` at 20 %).

### 4.3 Contrast (WCAG 2.1 AA, NFR-ACC-01)

| Pair | Ratio (approx.) | Verdict |
|---|---|---|
| `dark` on `surface` | 17.9 : 1 | Pass |
| `primary` on `surface` | 7.4 : 1 | Pass (AAA) |
| White on `primary` | 7.4 : 1 | Pass |
| `muted` on `surface` | 4.8 : 1 | Pass (body text) |
| `muted` on `bg` | 4.6 : 1 | Pass, minimum — do not lighten |
| `danger` on `surface` | 4.8 : 1 | Pass |
| `danger` (#DC2626) on `danger-light` | 4.4 : 1 | **Fail for text** → use `danger-text` (≈ 5.9 : 1) |
| `success` (#16A34A) on white | 3.3 : 1 | **Fail for text** → use `success-text` (≈ 5.0 : 1) |
| `warning` (#E88900) on white | 2.9 : 1 | **Fail for text** → use `warning-text` (≈ 5.0 : 1) |

The reference UI used `success` and `warning` for badge text; GoParcel uses the `-text` tokens instead. Every new colour pair is checked before use.

### 4.4 Colour meaning

Teal = act / GoParcel. Amber = attention or highlight (never "error"). Green = done, safe, money arrived. Red = error, destructive, blocked. Grey = neutral, ended, inactive. **Colour is never the only signal** — every status also has a word and, where useful, an icon.

---

## 5. Typography

| Item | Specification |
|---|---|
| Font files | **Variable fonts**: one Manrope variable file plus one Noto Sans Devanagari variable file, each subset to the scripts used — 2 families, 2 files (§14). Loaded with `next/font` (self-hosted, `display: swap`) |
| Latin font | **Manrope** variable (from the reference); the scale uses weights 400, 500, 600, 700, 800 from the one file |
| Devanagari font | **Noto Sans Devanagari** variable; the scale uses weights 400, 600, 700 from the one file — Manrope has no Hindi glyphs; the pair is checked visually in the design pass |
| Numbers | Tabular figures for money, codes, counts and times (`font-variant-numeric: tabular-nums`) |
| Money | `₹1,64,560.50` with Indian grouping (`en-IN`); whole rupees where the amount has no paise |
| Dates and times | IST; "Fri, 29 Nov · 6:40 pm"; relative only for < 24 h ("in 2 h") |

Type scale (mobile-first; desktop may step up one size for headings):

| Style | Size / line height | Weight | Use |
|---|---|---|---|
| Display | 30 / 36 | 800 | Landing promise |
| H1 | 24 / 32 | 800 | Screen title |
| H2 | 18 / 26 | 700 | Card and section titles |
| H3 | 16 / 24 | 700 | Sub-sections, list titles |
| Body | 14 / 22 | 400–500 | Default text |
| Body large | 16 / 24 | 500 | Handover instructions, recipient page |
| Small | 12 / 18 | 500 | Captions, hints, meta |
| Overline | 11 / 16, tracking 0.08 em, uppercase | 700 | Status badges, breadcrumb |
| **Handover code** | 40 / 48, letter-spacing 0.2 em | 800 | Pickup, delivery and return codes |
| **Amount** | 28 / 34 | 800 | Price on match detail and payment, earnings total |

Hindi uses the same scale with line height +4 px and never uppercase.

---

## 6. Layout and spacing

| Item | Specification |
|---|---|
| Grid | 4 px base; spacing steps 4, 8, 12, 16, 20, 24, 32, 40, 48 |
| Page padding | 16 px mobile, 24 px ≥ 640 px |
| Content width | App pages max 1024 px; forms and single tasks (login, OTP, payment, handover, recipient page) max 448 px centred |
| Section rhythm | 24 px between sections; 12 px between cards in a list |
| Header | Sticky, 56 px, white at 90 % with backdrop blur, bottom border; horizontal logo left; bell and avatar right (App Flow §2.1) |
| Bottom navigation (mobile) | 5 tabs — **Home · Parcels · Trips · Bookings · More** (App Flow §2.1) — icon 20 px + label 11 px, active = `primary`, safe-area padding; hidden ≥ 768 px |
| Desktop navigation | Left sidebar 240 px with the same items, active item on `primary-light` (App Flow §2.1) |
| Banners | Full-width stack directly under the header, in App Flow §2.2 priority order |
| Bottom action bar | On long forms and handover screens the primary action sits in a sticky bottom bar (safe-area aware) so it is always reachable by thumb |

Breakpoints: 0 (mobile), 640, 768 (sidebar appears), 1024, 1280 (staff console).

---

## 7. Shape, elevation and depth

| Element | Radius | Border | Shadow |
|---|---|---|---|
| Button, input, select, small tile | 12 px | 1 px `border` (inputs) | primary button: teal soft shadow |
| Card | 16 px | 1 px `border` | `sm`; hover `md` + border `primary` at 30 % |
| Dialog / bottom sheet | 16 px (sheet: top corners only) | — | `xl` over 40 % black scrim |
| Badge, chip, avatar | full | — | — |
| Empty state | 16 px | 1 px **dashed** `border` | — |

---

## 8. Iconography and imagery

- **`lucide-react`** only (TD-08), 2.2 stroke on nav, 2 elsewhere. Sizes: 20 px nav, 18 px in tiles, 16 px inline.
- Icon tiles: 40 × 40 (lists) or 48 × 48 (cards), radius 12, `primary-light` background, `primary` icon.
- **No emoji in interface chrome** (the reference used 👋 and 📦; GoParcel uses icons instead — emoji render differently across Android versions).
- Mode icons: Train (`TrainFront`), Bus (`Bus`), Car (`Car`). Parcel (`Package`), Travel Partner (`UserRoundCheck`), Verified (`BadgeCheck`), Money (`Wallet`), Code (`KeyRound`), Camera (`Camera`), Pending sync (`CloudOff` → `RefreshCw`).
- Illustrations (empty states, onboarding): simple line style in teal + amber matching the logo; SVG ≤ 8 KB each; none on handover or recipient pages.
- Photos are user evidence only (packing, handover, delivery) — shown in rounded 12 px frames with the server time stamp under them.

---

## 9. Motion

| Motion | Spec | Use |
|---|---|---|
| Fade-in | 350 ms ease-out, translate Y 6 px → 0 | Page content on load (reference `animate-fade-in`) |
| Scale-in | 400 ms ease-out, 0.94 → 1 | Dialogs, bottom sheets, success ticks (reference `animate-scale-in`) |
| Press | scale 0.98 | All buttons |
| Progress | Indeterminate bar or spinner within 300 ms (PRD §5.7) | Loading |

`prefers-reduced-motion` turns all of these off. No motion on code display, countdowns or money amounts.

---

## 10. Components

All live in `packages/ui` (TRD §5) as owned Radix/shadcn-style components. Names below are the component names engineers use.

| Component | Visual specification | Notes |
|---|---|---|
| **Button** | Variants: `primary` (teal fill), `secondary` (`primary-light` fill, teal text), `outline` (white, border), `ghost` (text), `danger` (red fill). Sizes: `sm` 36 px, `md` 44 px, `lg` 52 px tall. Loading = spinner + "Please wait…". Disabled 50 % opacity. | Handover and recipient primary actions always `lg`, full width. Minimum touch target 44 × 44 everywhere, 48 × 48 on handover screens. |
| **Input / Select / Textarea** | 48 px tall, radius 12, 1 px border, 16 px horizontal padding; label above (14 px semibold); hint below (12 px `muted`); error below (12 px `danger`) and red border; focus = `primary` border + 2 px ring at 15 % | Font size 16 px on mobile inputs to stop iOS zoom |
| **City select** | Searchable combobox (Radix) listing pilot cities with state; recent choices first | Used for From/To city (PD-14) |
| **OTP / code input** | Six boxes 44 × 52 (48 × 56 ≥ 640 px), radius 12, centred bold 18 px digits, auto-advance, paste fills all, `autocomplete="one-time-code"` | One accessible group label ("6-digit code"); used for login OTP and handover code entry |
| **Handover code display** | White card, 40 px tabular digits split 3 + 3 ("482 · 913"), "Tap to show" mask until tapped, "Never share your code by phone" under it | Codes only after tap (PD-12); screen brightness hint on handover screens |
| **Card** | Surface, radius 16, border, `sm` shadow, 16–20 px padding; `hover` variant for tappable cards | |
| **Hero action card** | Teal gradient, white text, 48 px icon tile at 15 % white, title 18 px/800, one white button with teal text | Home "Send a parcel" / "Create trip" (wording as App Flow) |
| **Stat tile** | Small card, centred value 18 px/800, label 11 px `muted`; in a 3-column grid | Home summaries, money |
| **Route card** | Origin city (18 px/800), connector line with arrow tile, destination city; pickup and delivery **stops** under each city in 12 px; mode icon; date/time | Matches, bookings, tracking (PD-14 concrete stops) |
| **Match result card** | Route card content + Travel Partner row (avatar initial, first name + initial, `BadgeCheck`, rating ★ amber, completed count) + halt time per stop + **short-halt** badge + price (Amount style) + ETA | MATCH-001; same card for offers |
| **Status badge** | Pill, 11 px/700 uppercase on light tone background (see §10.1) | Always shows the word |
| **Step timeline** | Vertical steps; done = green filled circle with ✓ and green line; current = teal filled; upcoming = outlined grey; each step has label + time | Tracking (TRACK-001), onboarding checklist |
| **Banner** | Full-width, radius 12, 12–16 px padding, icon left, text, optional action link right. Tones: info (`primary-light`), success, warning, error, **system** (dark, for SIMULATION) | App Flow §2.2 banners, PRD §5.7 states. Restriction variants in §10.2 |
| **Dialog / bottom sheet** | Mobile: bottom sheet; ≥ 640 px: centred dialog max 448 px; title 18 px/800; body; primary + secondary buttons stacked on mobile | Every ▣ confirmation in the App Flow; destructive confirms use `danger` button and state the consequence and any fee |
| **Empty state** | Dashed card, 56 px icon tile, title 16 px/700, one line of help, one action | PRD §5.7 empty states |
| **Skeleton** | `border`-coloured blocks with a subtle shimmer, matching the final layout | Within 300 ms |
| **Countdown** | Amount style digits mm:ss in a warning-tinted pill; turns red under 2 min | Payment window (15 min), choice windows |
| **Price block** | Label + Amount; breakdown rows (price, and for Travel Partners commission + GST + "You earn") in tabular figures | PRICE-002, booking detail, payment |
| **Money statement row** | Description, date, amount right-aligned; credits green text, debits dark with minus sign; dues and holds labelled with a badge | `/money`, payout statement |
| **Camera capture** | Full-width viewfinder 4:3, dark frame, large round shutter 72 px, guidance text above ("Show what's inside"), retake/use buttons | HAND-003 (no gallery) |
| **Upload progress** | Thin progress bar under each photo + "Saved — uploading" / "Uploaded ✓" / "Retrying…" | 10-minute retry (D-16) |
| **Pending-sync chip** | `CloudOff` icon, amber-tinted pill "Saved — will verify when you're back online" | PD-27 |
| **Rating** | Five 32 px amber stars, tags as chips | RATE-001 |
| **KYC / verification card** | Icon tile + title + status badge + one line + one button; tones follow status | Onboarding, account status |
| **Back link** | `ArrowLeft` 16 px + label, `muted` → `dark` on hover | Detail pages |

### 10.1 Status badge tones

| Tone | Booking states | Delivery states | Payable items (earnings, compensation, cash refunds) | Payout legs and refunds | Contingent credits |
|---|---|---|---|---|---|
| **Neutral** (grey) | REQUESTED, OFFERED, EXPIRED, REJECTED, PAYMENT_EXPIRED, CLOSED_RETURNED | PENDING_PICKUP, RETURNED | PENDING_WINDOW, VOID | Leg PLANNED · refund REQUESTED | LAPSED ("lapsed") |
| **Attention** (amber) | ACCEPTED_AWAITING_PAYMENT | EXCEPTION, RETURN_IN_TRANSIT | ON_HOLD | UNKNOWN (staff only) | OPEN, PARTIALLY_FUNDED ("waiting for sender") |
| **Active** (teal) | CONFIRMED, IN_FULFILMENT | IN_TRANSIT | ELIGIBLE, IN_PAYOUT | SUBMITTED | — |
| **Success** (green) | COMPLETED | DELIVERED | PAID | Leg PAID, SETTLED_INTERNALLY · refund SUCCEEDED | FUNDED |
| **Ended / problem** (red) | CANCELLED_*, CANCELLED_AT_PICKUP, CLOSED_LOST, CLOSED_ABANDONED | LOST, ABANDONED, CANCELLED | — | FAILED | — |

Returned outcomes (booking CLOSED_RETURNED, delivery RETURNED) are both **Neutral**: the parcel is safely back, but it was not delivered. State names follow Architecture v1.2 §7.1.

Users never see raw state names: each badge shows plain words from the copy file ("Waiting for payment", "On the way", "Delivered", "Refunded") in English or Hindi.

### 10.2 Restriction and dues banner variants

The text and when each banner shows come from App Flow §2.2; this table fixes only the look.

| Variant | Example text | Tone | Icon (lucide) | Action link |
|---|---|---|---|---|
| Restricted — dues | "Clear your dues of ₹X to continue" | error (`danger-light`, `danger-text`) | `Wallet` | "Pay dues" |
| Restricted — reliability review | "Your Travel Partner account is under review" | warning (`warning-light`, `warning-text`) | `ShieldAlert` | "See why" |
| Restricted — other reason | "Your account is restricted — contact support" | error | `ShieldAlert` | "See why" |
| Dues, not restricted (cash paused or sender dues) | "Dues ₹X — cash bookings paused" | warning | `Wallet` | "Pay dues" |

The amount uses tabular figures; the banner never shows the internal reason code.

---

## 11. Rough view of each screen

Rough, low-fidelity layouts (mobile, 360 px wide) showing **where things sit and how they look** — not what buttons do. Button behaviour, destinations and journeys are in the App Flow only. Every App Flow page uses one of the templates below (§11.18 maps them). Legend: `[ Button ]` primary teal · `( Button )` secondary/outline · `▢` icon tile · `●` badge · `▓` image/photo · `═` sticky bar. Emoji in these mock-ups (🔔 🚆 🚌 📞 💬 🛡 ☁) are placeholders for `lucide-react` icons (`Bell`, `TrainFront`, `Bus`, `Phone`, `MessageCircle`, `ShieldCheck`, `CloudOff`); the interface itself uses no emoji (§8).

### 11.1 W1 — Entry (landing, login, OTP, recovery, re-consent, result pages)

```
┌────────────────────────────────┐
│                                │
│        [ GoParcel logo ]       │  full lockup, centred
│                                │
│  Send it with someone already  │  H1 / Display, centred
│        going there.            │
│                                │
│  Mobile number                 │  label
│  ┌──────────────────────────┐  │  48 px input
│  │ +91  98765 43210         │  │
│  └──────────────────────────┘  │
│  By continuing you agree to…   │  small, muted, links teal
│                                │
│  [        Send code        ]   │  lg, full width
│                                │
│  ▢ Verified Travel Partners ·  │  trust strip, primary-light
│    photo proof at handovers    │
└────────────────────────────────┘
OTP variant: H1 "Enter the code", six 44×52 boxes in a row, timer + "Resend" link under them.
```

### 11.2 W2 — Home with Send / Travel tabs

```
┌────────────────────────────────┐
│ [logo]              🔔   (A)   │  sticky header
├────────────────────────────────┤
│ ● banner (if any)              │
│ Good evening, Priya            │  H1
│ ┌────────────┬────────────┐    │  segmented control
│ │   Send ✓   │   Travel   │    │
│ └────────────┴────────────┘    │
│ ┌──────────────────────────┐   │  hero card (teal gradient)
│ │ ▢  Your parcel, carried   │  │
│ │    by a verified          │  │
│ │    Travel Partner         │  │
│ │    [ Send a parcel → ]    │  │  white button
│ └──────────────────────────┘   │
│ ┌──────┐ ┌──────┐ ┌──────┐     │  stat tiles
│ │  2   │ │  5   │ │  1   │     │
│ │Active│ │ Done │ │Offers│     │
│ └──────┘ └──────┘ └──────┘     │
│ Recent                 See all │  H2 + link
│ ┌──────────────────────────┐   │  list card
│ │ ▢ Indore → Bhopal  ●On way│  │
│ │   GP-7K3Q9 · Fri 6:40 pm  │  │
│ └──────────────────────────┘   │
├────────────────────────────────┤
│ Home Parcels Trips Bookings More│ bottom nav
└────────────────────────────────┘
Travel tab: hero "Create trip"; stats Earnings · Deliveries · Trips; "Upcoming trip" route card.
```

### 11.3 W3 — List (parcels, trips, bookings, notifications, claims, support cases, vehicles)

```
┌────────────────────────────────┐
│ header                         │
│ My parcels                     │  H1
│ (All) (Open) (Booked) (Closed) │  filter chips, horizontal scroll
│ ┌──────────────────────────┐   │
│ │ ▢ Indore → Bhopal  ●Open  │  │  list card ×N, 12 px gap
│ │   M · 2.5 kg · ₹180 est.  │  │
│ └──────────────────────────┘   │
│ ┌──────────────────────────┐   │
│ │ ▢ Indore → Ujjain ●Booked │  │
│ └──────────────────────────┘   │
│ (empty: dashed card, icon,     │
│  one line, one button)         │
│ bottom nav                     │
└────────────────────────────────┘
```

### 11.4 W4 — Form (create/edit parcel, declaration, settings, payout account, new claim, delay, vehicle, support case)

```
┌────────────────────────────────┐
│ ← Back                         │
│ Send a parcel                  │  H1
│ ┌ Route ───────────────────┐   │  grouped card
│ │ From city  [ Indore    ▾]│   │
│ │ To city    [ Bhopal    ▾]│   │
│ └──────────────────────────┘   │
│ ┌ Parcel ──────────────────┐   │
│ │ Size  (S) (M✓) (L)        │   │  segmented chips
│ │ Weight [ 2.5 ] kg         │   │
│ │ Declared value [ ₹ 3,000 ]│   │
│ └──────────────────────────┘   │
│ ┌ Recipient ───────────────┐   │
│ └──────────────────────────┘   │
╞════════════════════════════════╡  sticky bottom bar
│ Estimated ₹180   [ Continue ]  │
└────────────────────────────────┘
```

### 11.5 W5 — Stepper (trip wizard, KYC steps, Travel Partner checklist)

```
┌────────────────────────────────┐
│ ← Back            Step 2 of 5  │
│ ●──●──○──○──○                  │  step dots (teal done/current)
│ Your route                     │  H1
│ ┌──────────────────────────┐   │
│ │ 1 Indore Jn   dep 06:40   │  │  stop rows
│ │ 2 Dewas       halt 2 min ●│  │  short-halt badge (amber)
│ │ 3 Bhopal Jn   arr 10:15   │  │
│ └──────────────────────────┘   │
│ ( + Add stop )                 │
╞════════════════════════════════╡
│ ( Back )           [ Next ]    │
└────────────────────────────────┘
Checklist variant: vertical step timeline with ✓ done / current / upcoming and one button per row.
```

### 11.6 W6 — Results (matches, offers, open parcels)

```
┌────────────────────────────────┐
│ ← Back                         │
│ 4 Travel Partners found        │  H1
│ Sort: (Arrival✓) (Rating) (Price)│ chips
│ Requests used 2 of 3           │  small muted
│ ┌──────────────────────────┐   │  match result card
│ │ 🚆 Indore Jn → Bhopal Jn  │  │
│ │ Fri 06:40 → 10:15         │  │
│ │ halt 5 min · 2 min ●short │  │
│ │ (R) Rahul S. ✔ ★4.8 · 32  │  │  avatar initial, badge, rating
│ │                 ₹180  >   │  │  amount right
│ └──────────────────────────┘   │
└────────────────────────────────┘
Open-parcels variant: same card, parcel facts instead of the trip, "You earn ₹153" in place of the price.
```

### 11.7 W7 — Detail with sticky action (booking, parcel, trip, match detail)

```
┌────────────────────────────────┐
│ ← Bookings                     │
│ ●Waiting for payment           │  status badge
│ Pay within 14:32               │  H1 + countdown pill
│ ┌ route card ──────────────┐   │
│ │ INDORE                    │  │
│ │  ↓ Indore Jn · 06:40      │  │
│ │ BHOPAL                    │  │
│ └──────────────────────────┘   │
│ ┌ Travel Partner ──────────┐   │
│ │ (R) Rahul S. ✔ ★4.8      │   │
│ └──────────────────────────┘   │
│ ┌ Price ───────────────────┐   │
│ │ Price           ₹180.00   │  │  tabular figures
│ └──────────────────────────┘   │
│ Timeline (step timeline)       │
│ ( Cancel booking )             │  secondary, below content
╞════════════════════════════════╡
│ [        Pay ₹180 now       ]  │  one primary
└────────────────────────────────┘
```

### 11.8 W8 — Payment and confirmation (booking payment, dues breakdown and payment)

```
┌────────────────────────────────┐
│ Pay for your booking           │
│           ₹180                 │  Amount style, centred
│      ● Pay within 14:32        │
│ ┌──────────────────────────┐   │
│ │ Indore → Bhopal · Fri     │  │
│ │ Price           ₹180.00   │  │
│ └──────────────────────────┘   │
│ 🛡 Your money is held safely   │  info strip
│   until delivery               │
╞════════════════════════════════╡
│ [          Pay ₹180         ]  │
└────────────────────────────────┘
Status variant: centred spinner → green ✓ (scale-in) or red ✕ with one button.
```

### 11.9 W9 — Camera (pack parcel, handover/delivery photo, claim and loss photos)

```
┌────────────────────────────────┐
│ ✕          Step 1 of 4  ●●○○   │  dark top bar
│ Show what's inside             │  white text on dark
│ ┌──────────────────────────┐   │
│ │                          │   │
│ │     live camera 4:3      │   │
│ │                          │   │
│ └──────────────────────────┘   │
│            (◯)                 │  72 px shutter
│  ▓ ▓ thumbnails   ✓ Uploaded   │  upload state
└────────────────────────────────┘
Seal step: booking code "GP-7K3Q9" shown huge above the viewfinder.
```

### 11.10 W10 — Handover (pickup, delivery, return) — high-contrast

```
┌────────────────────────────────┐
│ Pickup · Indore bus stand      │  H2, dark on white
│ Bus · Seat 14                  │  H1 large
│ 🚌 Arriving 06:40 · halt 10 min│  strip (amber if short halt)
│ (R) Rahul is ~400 m away  ↗Map │  bus and car only
│ [Show my code ✓] [Enter their  │  segmented toggle
│  code instead]                 │  (labels as App Flow §5.4)
│ ┌──────────────────────────┐   │
│ │      4 8 2 · 9 1 3        │  │  40 px code (tap to reveal)
│ │ Never share your code by  │  │
│ │ phone                     │  │
│ └──────────────────────────┘   │
│ ☁ Saved — will verify when     │  pending-sync chip (if offline)
│   you're back online           │
│ ( 📞 Call ) ( 💬 Quick message )│
│ ── Problems ──────────────     │  separated section
│ ( Travel Partner didn't come ) │  outline, small
╞════════════════════════════════╡
│ [  Handed over — waiting… ]    │  52 px when shown
└────────────────────────────────┘
Train variant: "Coach S4 · Seat 32" and the strip "🚆 On time · halt 5 min" (running status);
no distance line — the Travel Partner's location is shown on bus and car trips only.
Car variant: meeting point in place of the seat, with "↗Map".
```

### 11.11 W11 — Tracking (delivery timeline, missed-delivery choice)

```
┌────────────────────────────────┐
│ ← Back                ●On way  │
│ Your parcel is on the move     │  H1
│ ETA Bhopal 10:30 (15 min late) │
│ ┌ route card ──────────────┐   │
│ └──────────────────────────┘   │
│ ┌ Timeline ────────────────┐   │
│ │ ✓ Booked       Thu 9:02   │  │
│ │ ✓ Picked up    Fri 6:41   │  │
│ │ ● On the way              │  │
│ │ ○ Delivered               │  │
│ └──────────────────────────┘   │
│ ▓ ▓ photos                     │
│ Get help                       │  link at bottom
└────────────────────────────────┘
Choice variant: two large option cards (radio) + countdown pill + one primary.
```

### 11.12 W12 — Money (overview with dues card and payout list, payout statement)

```
┌────────────────────────────────┐
│ Money                          │
│ ┌──────────────────────────┐   │  total card
│ │ Earnings this month       │  │
│ │ ₹2,460                    │  │  Amount style
│ └──────────────────────────┘   │
│ Pending · Waiting for sender ·  │  section headers
│ On hold · Paid                 │
│ ┌──────────────────────────┐   │  statement rows
│ │ GP-7K3Q9 Indore→Bhopal    │  │
│ │ Fri 29 Nov      +₹153.00  │  │  green credit
│ └──────────────────────────┘   │
│ ┌ amber card ──────────────┐   │  dues
│ │ Dues ₹45                  │  │
│ │ [ Pay dues ]              │  │
│ └──────────────────────────┘   │
└────────────────────────────────┘
```

### 11.13 W13 — Status (account status, KYC status, "no access" results, errors)

Account status uses the reason's tone and text from §10.2 (dues, reliability review, other). With several open reasons, the first one shown follows App Flow §2.2 (`DUES` first, then `RELIABILITY`, then others). Buttons are those of App Flow §8: **Pay dues** (dues only), **Appeal**, **Help**. Mock-up: restricted for dues.

```
┌────────────────────────────────┐
│            ▢ (large)           │  56 px icon tile, tone by status
│   Clear your dues of ₹1,050    │  H1 centred
│          to continue           │
│   What still works: …          │  body, muted
│   [        Pay dues       ]    │
│   ( Appeal )   ( Help )        │
└────────────────────────────────┘
```

### 11.14 W14 — Menu (More)

```
┌────────────────────────────────┐
│ (P) Priya Sharma  ✔ Verified   │  profile row
│ ▢ Money                     >  │
│ ▢ Claims                    >  │
│ ▢ Help                      >  │
│ ▢ Profile & settings        >  │
│ ▢ Language   English / हिन्दी  │
│ ( Log out )                    │
└────────────────────────────────┘
```

### 11.15 W15 — Recipient page (minimal, no navigation)

```
┌────────────────────────────────┐
│ [logo small]          EN | हि  │
│ A parcel from Priya            │  H1
│ Arriving Bhopal Jn ~10:30      │
│ ┌──────────────────────────┐   │
│ │ Coach S4 · Seat 32        │  │  meeting place, large
│ │ Cash to pay: ₹180         │  │  only for COD
│ └──────────────────────────┘   │
│ [     Tap to show codes     ]  │
│ ( 📞 Call )  ( Report a problem)│
│ Privacy notice (small)         │
└────────────────────────────────┘
```

### 11.16 W16 — Dialog / bottom sheet (every confirmation)

```
│ ░░░░░░░░ dimmed page ░░░░░░░░ │
┌────────────────────────────────┐
│ ▬                              │  grab handle
│ Cancel this booking?           │  H2
│ You'll be refunded ₹170.       │  consequence + fee in plain words
│ A ₹10 cancellation fee applies.│
│ [      Yes, cancel      ]      │  danger for destructive
│ (      Keep booking     )      │
└────────────────────────────────┘
```

### 11.17 W17 — Staff console (desktop)

```
┌──────────┬───────────────────────────────────────────┐
│ GoParcel │ Disputes · 12 open   [search……]  (filters)│
│ Dashboard├──────────────────────────────┬────────────┤
│ KYC   (4)│ ID      Type     Age   ●State │ Detail     │
│ Tickets  │ D-1042  Damaged  2d    ●Open  │ drawer:    │
│ Deliver. │ D-1039  Not del. 3d    ●Open  │ evidence ▓ │
│ Disputes │ …                             │ history    │
│ Risk     │                               │ ────────── │
│ Finance  │                               │ reason [▾] │
│ Switches │                               │ [Decide]   │
│ Approvals│                               │ ✋ needs   │
│          │                               │ 2nd approver│
└──────────┴──────────────────────────────┴────────────┘
Dashboard variant: queue tiles (count + oldest age chip) in a grid.
```

### 11.18 Which template each page uses

| Template | App Flow pages |
|---|---|
| W1 Entry | `/`, `/login`, `/login/verify`, `/login/recycled` (selfie step and its no-match result, as variants of W1), `/recover`, re-consent, `/onboarding/profile` |
| W2 Home | `/home` (Send and Travel tabs) |
| W3 List | `/parcels`, `/trips`, `/bookings`, `/notifications`, `/disputes`, `/help`, `/travel/vehicles` |
| W4 Form | `/parcels/new`, `/parcels/:id/edit`, `/parcels/:id/declaration`, `/trips/:id/edit`, `/trips/:id/ticket`, `/trips/:id/delay`, `/travel/vehicles/new`, `/money/payout-account`, `/disputes/new`, `/disputes/:id/appeal`, `/help/cases/new`, `/settings*`, `/bookings/:id/rate` |
| W5 Stepper | `/trips/new`, `/kyc`, `/kyc/verify`, `/kyc/selfie`, `/travel/onboarding` |
| W6 Results | `/parcels/:id/matches`, `/parcels/:id/offers`, `/trips/:id/open-parcels` |
| W7 Detail | `/bookings/:id`, `/parcels/:id`, `/trips/:id`, `/parcels/:id/matches/:resultKey`, `/trips/:id/open-parcels/:resultKey`, `/disputes/:id`, `/help/cases/:id`, `/bookings/:id/receipt` |
| W7 Detail, text variant | `/legal/terms`, `/legal/privacy`, `/legal/refunds`, `/legal/recipient-privacy` (back link, H1, "last updated" date, Body text at max 640 px; no sticky action bar) |
| W8 Payment | `/bookings/:id/pay`, `/bookings/:id/pay/status`, `/money/dues` |
| W9 Camera | `/deliveries/:id/pack`, photo steps of pickup/delivery/return, `/deliveries/:id/report`, `/deliveries/:id/evidence` (viewer) |
| W10 Handover | `/deliveries/:id/pickup`, `/deliveries/:id/deliver`, `/deliveries/:id/return`, `/trips/:id/handovers` (list header in W3 style) |
| W11 Tracking | `/deliveries/:id`, `/deliveries/:id/missed` |
| W12 Money | `/money` (one page: total card, earnings sections, refunds, dues card and the payout list, whose rows use the W3 list-row style), `/money/payouts/:id` |
| W13 Status | `/account/status`, `/kyc/status`, no-access results (other than `/login/recycled` and the `/recover` results, which are W1), error pages |
| W14 Menu | `/more` |
| W15 Recipient | `/r/:token` |
| W16 Dialog | every ▣ confirmation |
| W17 Staff | all `/admin/*` |

---

## 12. Accessibility (NFR-ACC-01, WCAG 2.1 AA)

- Contrast per §4.3; focus ring 2 px `primary` at 40 % with 2 px offset on every interactive element.
- Touch targets ≥ 44 × 44 (≥ 48 × 48 on handover and recipient pages); 8 px minimum gap between adjacent targets.
- Every icon-only button has a label; status badges and colour states always include text.
- Code and OTP inputs announce "digit N of 6"; errors are announced (`aria-live="polite"`).
- Forms: labels always visible (no placeholder-only fields).
- Supports 200 % text zoom without horizontal scrolling at 320 px.
- Reduced motion respected (§9).
- Sunlight: handover screens use the highest-contrast palette and avoid light grey text.

---

## 13. Localisation

- Every string through `next-intl`; no text baked into images.
- Layouts tolerate +30 % text length; buttons wrap to two lines rather than truncate; no fixed-width labels.
- Hindi uses the Devanagari font (§5) and +4 px line height; numerals stay Western Arabic (0–9) in both languages for codes and money.
- Language switch in `/more` and on the landing page; the recipient page follows the device language with a one-tap switch.

---

## 14. Performance rules for design

- Logo and icons as SVG; raster images WebP/AVIF, `srcset`, lazy below the fold.
- Fonts: variable, subset (Latin + Devanagari), self-hosted — at most 2 families and 2 font files in total (one Manrope variable file, one Noto Sans Devanagari variable file; §5).
- No map SDK, no video, no animation libraries; CSS transitions only.
- Handover and recipient pages stay within the 170 KB JavaScript budget (TD-13) and use no illustrations.

---

## 15. Design deliverables (the design pass)

| # | Deliverable | Form |
|---|---|---|
| DD-1 | Logo set per §3.1 (SVG redraw of the mark, lockups, one-colour, favicon set, PWA icons incl. maskable, Open Graph image 1200 × 630) | `assets/brand/` |
| DD-2 | Design tokens (colour, type, radius, shadow, spacing) as Tailwind theme + CSS variables | `packages/ui` |
| DD-3 | Component library per §10 with all states (default, hover, focus, pressed, disabled, loading, error) | `packages/ui` + a component preview page |
| DD-4 | High-fidelity mobile mock-ups (built from the §11 rough views) for: login/OTP, Home (both tabs), create parcel, matches, booking detail (3 states), payment, pack, **pickup (both views)**, tracking, recipient page, money | Figma or HTML prototypes |
| DD-5 | Staff console: dashboard, one queue, one detail drawer | Same |
| DD-6 | Copy file (English + Hindi) for all App Flow §9 messages, badges and banners | `next-intl` message files |
| DD-7 | Accessibility check report (contrast, axe, screen reader pass on handover screens) | `docs/drafts/ux/` |

Deliverable IDs were D-1 … D-7 in v1.0; they are renamed DD-1 … DD-7 so they cannot be read as PRD decisions D-01 … D-22. The Implementation Plan uses the same IDs.

---

## 16. What was taken from the reference repository

Source: `github.com/shubh03210/Go-Parcel` (cloned 27 Nov 2026), **UI layer only**.

| Taken (visual language) | Not taken |
|---|---|
| Logo file (`assets/logo.png`, saved unchanged as `assets/brand/goparcel-logo.png`) | Any backend, API, data model, workflow, auth, payment or business logic |
| Colour palette (`primary` teal family, slate neutrals, success/warning/danger), with AA fixes in §4.3 | Its navigation structure (role-based Sender/Traveler apps, KYC tab, role-selection screen) — GoParcel uses one account with Send/Travel tabs per App Flow |
| Manrope font and weights | Its routes and screen list — GoParcel's are in the App Flow |
| Component styling: rounded-xl buttons and inputs, rounded-2xl cards with soft shadows, gradient hero card, stat tiles, route card, step timeline, status pills, dashed empty state, banners, modal, OTP boxes, sticky blurred header and bottom nav | Emoji in headings; uppercase raw status names; dev/stub hints on login and OTP |
| Motion (fade-in, scale-in, press scale) | Its copy beyond the promise line |

## 17. Open items for the design pass

From PRD §5.8: visual identity details beyond this brief, coach/seat finding illustrations, final Hindi copy, the camera UX on low-end Android, the accessible 6-digit code pattern (§10 gives the starting spec). Plus: vector redraw of the logo mark (DD-1). The Devanagari font is Noto Sans Devanagari (variable, §5); the earlier Mukta alternative is dropped so that the variable-font rule holds.

## 18. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 27 Nov 2026 | First draft from the approved documents and the reference UI |
| 0.2 | 27 Nov 2026 | Split from the App Flow made explicit (§0); §11 replaced by rough wireframes of 17 screen templates and a page-to-template map; behaviour wording removed |
| **1.0** | 27 Nov 2026 | **Approved by the product owner** (from v0.2) |
| 1.1 | 30 Nov 2026 | **Draft.** Cross-document audit fixes (`docs/archive/reviews/cross-document/`: audit-3 F4–F7, F11, F13; audit-5 items 5, 8 and 10), aligned with PRD v2.4, Architecture v1.2, TRD v1.1 and App Flow v1.1: W10 mock-up is a bus trip with distance, train variant shows running status (§11.10); variable fonts, 2 files (§5, §14); `/legal/*` mapped, `/kyc/status` mapped once, W8/W11/W12 headings match the map (§11.18); status badge table split into payable items, payout legs and refunds, contingent credits, with returned outcomes both neutral (§10.1); restriction and dues banner variants (§10.2); emoji legend (§11); "Create trip" and "dues" wording aligned with the App Flow (§3.3, §10, §11.2); deliverables renamed DD-1 … DD-7 (§15). Round 2 (`2026-11-30_r2-audit-3-appflow-brief.md` L3, L4; r2-audit-5 L4): W2 hero button **Send a parcel**, W12 dues card **Pay dues**, W13 uses "Clear your dues of ₹X to continue", **Pay dues**, **Appeal** and **Help**, and the App Flow §2.2 reason order (§11.2, §11.12, §11.13); `/login/recycled` mapped only to W1 and `/money` only to W12, with their variants described (§11.18, W3 and W12 headings); header status row points to `docs/README.md` |
| 1.1 (round 3) | 1 Dec 2026 | Round-3 final verification: W10 labels as App Flow (**Show my code**, **Enter their code instead**, **Quick message**); `/recover` results mapped to W1 only |
| **1.1** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| **1.2** | 11 Dec 2026 | **Approved with the P1-20 pull request.** Found by the token contrast test while building the tokens (DD-2): `danger` on `danger-light` is 4.4 : 1, below AA for text. New token `danger-text` (`#B91C1C`) for error text on `danger-light`, as `success-text` and `warning-text` already do (§4.1, §4.3); the dues-restriction banner uses it (§10.2). `danger` stays for error text on white, destructive buttons and icons |
