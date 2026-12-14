# FGSN WhatsApp Marketing Team Playbook
**How to Create Approved Templates, Broadcast for Maximum ROI, and Avoid Meta `131049` Delivery Blocks**

---

## 1. Golden Rule: How Meta Delivery & Pricing Actually Work

Meta enforces **Per-User Frequency Capping** (Error `131049` — *"Meta not delivering"*): every WhatsApp user can only receive a limited number of **Marketing** templates across **all businesses combined** in a rolling 24–48 hour window. Users who ignore promotional messages get a tighter personal cap.

**What IS exempt from `131049` frequency capping:**
1. **Free-form / bot replies inside a 24-hour Customer Service Window** (opened the moment a customer replies or taps a Quick Reply button).
2. **`UTILITY` templates** (genuine post-action confirmations, reminders, receipts) and **`AUTHENTICATION`** templates (OTPs).

> **Core Strategy:** Don't try to sell everything inside cold Marketing templates. Use short, high-engagement messages with **Quick Reply buttons** to get the customer to **tap or reply first**. Once they reply, the 24-hour window opens — send brochures, pricing, course links, and follow-ups freely inside that window, and route hot leads straight to your **Call Sheets**.

---

## 2. Choosing the Right Template Category

| Category | When to Use | Allowed Content | `131049` Cap Applies? |
| :--- | :--- | :--- | :--- |
| **`MARKETING`** | Offers, course launches, MasterClass invites, lead reactivation, cold outreach | Promotions, discounts, announcements, CTAs | **Yes** |
| **`UTILITY`** | **Only** when triggered by a real user action (registration confirmation, 1-hour session reminder, booking update, fee receipt) | Strictly factual / transactional info. **No** promo words (*offer, discount, off, sale, free, limited time, exclusive*) | **No** |
| **`AUTHENTICATION`** | Login / verification OTP codes only | Standard OTP copy only | **No** |

> **Never disguise promotional copy as `UTILITY`.** Meta's automated classifier will reject it, reclassify it as `MARKETING` (billing marketing rates), or pause the template.

---

## 3. Technical Rules for Templates in FGSN ERP

Follow these exact rules on the **Templates** page so your templates are approved by Meta and work in **Broadcasts**:

### A. Naming & Language
- **Template Name:** Lowercase letters, numbers, and underscores only (e.g., `fgsn_webinar_invite_dec26`). No spaces or uppercase.
- **Language:** Pick the exact language (`en` or `en_US`) matching your copy and keep it consistent.

### B. Variables (`{{1}}`) — Critical for Broadcasts
- **Use at most ONE variable in the body: `{{1}}`** (for the contact's first name).
  - Broadcasts automatically fill `{{1}}` with the contact's saved name (or `"there"` if only a phone number is saved).
- **Do NOT use `{{2}}`, `{{3}}`, etc. in Broadcast templates** — the Broadcast launcher rejects templates with more than `{{1}}`.
- **Do NOT put variables in the Header or Button URLs** — Broadcasts reject header variables and dynamic button URLs.
- Always provide realistic **Sample Values** when submitting to Meta (e.g., `{{1}}` = `Rahul`).

### C. Header Rules
- **Text Header:** Max **60 characters**. **No newlines, no emojis, no asterisks (`*`)** — Meta rejects text headers containing those (`Error 100 / 2388072`).
- **Media Header (`IMAGE`, `VIDEO`, `DOCUMENT`):** Upload a clean, crisp file or public URL. Avoid blurry screenshots or walls of text inside images; keep posters clean with 1 clear headline.

### D. Body Copy Best Practices
- **Keep it under 3–5 short lines** (readable without tapping *Read more*).
- Put the **hook in the first line** (shown in the phone lock-screen notification).
- Use WhatsApp formatting sparingly (`*bold*` for 1–2 key phrases, short bullet points).
- Avoid spam triggers (ALL CAPS, excessive exclamation marks `!!!`, or 5+ emojis).

### E. Buttons (Maximum 3 — Always Include a Quick Reply!)
- **Always add at least 1 `QUICK_REPLY` button** on outreach templates (e.g., `"Yes, Send Details"`, `"Book Free Call"`, `"Register Now"`).
  - **Why:** A URL click takes them to a browser without opening the 24h WhatsApp chat window; a **Quick Reply tap** opens the 24h window, triggers your **Reply Rule / FGSN Bot**, tags the lead, sends an instant automated reply with your link, and adds them to **Call Sheets**!
- Optionally add a `"Stop Updates"` Quick Reply button on cold marketing campaigns so uninterested users opt out cleanly instead of hitting **Report / Block** in WhatsApp (which hurts your account Quality Rating).

---

## 4. High-ROI Templates Blueprint (Ready to Adapt)

### Blueprint 1: Cold / Lead Outreach (`MARKETING`)
- **Header:** `IMAGE` (clean course/masterclass banner) or `TEXT` (`FGSN Live MasterClass`)
- **Body:**
  ```text
  Hi {{1}},

  We're hosting a live session on building a career in Sports Management & Analytics this weekend.

  Want us to send the schedule and free seat link?
  ```
- **Buttons:**
  1. `QUICK_REPLY`: `Yes, Send Details`
  2. `QUICK_REPLY`: `Talk to Advisor`
  3. `QUICK_REPLY`: `Not Interested`

### Blueprint 2: Registered User Reminder (`UTILITY`)
*(Send only to contacts who actually registered)*
- **Header:** `TEXT` (`Session Reminder`)
- **Body:**
  ```text
  Hi {{1}}, your registered FGSN live session starts in 1 hour.

  Tap below if you need the joining link or want to reschedule.
  ```
- **Buttons:**
  1. `QUICK_REPLY`: `Send Joining Link`
  2. `QUICK_REPLY`: `Reschedule`

---

## 5. Step-by-Step Broadcast Workflow in FGSN ERP

### Step 1: Set Up Reply Rules First (`Automations` page)
Before launching a broadcast with Quick Reply buttons:
1. Go to **Automations** → Create/verify a **Reply Rule** matching your template and exact Quick Reply button text (e.g., `"Yes, Send Details"`).
2. Set the rule to:
   - Add tag(s) (e.g., `Hot Lead - Yes Opt-In`, `MasterClass Interest`).
   - Send an **automatic reply** with the course brochure, registration link, or next steps (free inside the 24h window).
3. Every tap is automatically logged on the **Call Sheets** page as `Call pending` for your sales/counseling team.

### Step 2: Test on Internal Team First
1. Go to **Broadcasts** → **New broadcast**.
2. Select **`Internal Team Test Group`** first.
3. Send and verify on your own phone:
   - `{{1}}` fills with the contact's name cleanly.
   - Image/video header loads properly.
   - Tapping the Quick Reply button triggers the Reply Rule and adds the lead to **Call Sheets**.

### Step 3: Target Warm Segments Before Cold Lists
Always broadcast in priority order to keep engagement high and protect your Meta Quality Rating:
1. **Tier 1 (Highest ROI):** `YES leads` / `High intent` / `VIP Tier 1` / `Frequent buyers`.
2. **Tier 2 (Warm):** Recent inbound enquiries or course-specific tags.
3. **Tier 3 (Cold / Large Lists):** Send in **500-contact Batches** (`Batch 1`, `Batch 2`, etc.) rather than blasting everyone at once.
   - Watch **Delivered %** and **Read %** on the first 1–2 batches before scaling to the rest.
   - If a template gets low reads or high `131049` failures, improve the hook/copy before sending to remaining batches.

### Step 4: Respect Timing & Frequency
- **Best sending hours (IST):** `10:30 AM – 1:00 PM` and `4:30 PM – 8:00 PM` (avoid late nights or very early mornings).
- **Spacing:** Wait at least **48–72 hours** between marketing broadcasts to the same cold segment.

---

## 6. How FGSN ERP Protects Your Account from `131049` Automatically

The platform handles cooldowns and retries for you automatically:
1. **Automatic 2-Day Cooldown:** If Meta returns `131049` for a contact, broadcasts skip them for **2 days** so you don't waste sends or harm quality scores (`131050` opt-outs are rested 180 days; `131026` invalid numbers 30 days).
2. **Automatic 26-Hour Retry:** For server-sent broadcasts, recipients who hit `131049` are automatically retried **once after 26 hours** (after Meta's rolling 24h cap resets), skipping anyone who opted out.
3. **Instant Clear on Reply:** As soon as a contact messages you or taps a button, their `131049` cooldown clears immediately because their 24h window is now open.
4. **Live Tracking on Contacts Page:** Go to **Contacts** → click **`Meta not delivering: <count>`** (or filter by **Cooldown → Meta not delivering**) to see exact counts and export the list anytime.

---

## 7. Quick Pre-Launch Checklist for Every Campaign

- [ ] Template status is **`APPROVED`** (not `PENDING` or `REJECTED`).
- [ ] Category matches content (`MARKETING` for offers/outreach; `UTILITY` only for registered/transactional updates).
- [ ] Body has **at most `{{1}}`**; header and button URLs have **zero variables**.
- [ ] Text header has **no emojis, newlines, or `*`**.
- [ ] Includes at least one **`QUICK_REPLY` button** connected to a **Reply Rule** on **Automations**.
- [ ] Tested on **`Internal Team Test Group`** and verified on a real phone.
- [ ] Targeting warm segments or 500-contact batches first during business hours.
