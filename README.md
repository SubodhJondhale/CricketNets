# Neo Cricket Club — Net Booking

A mobile-friendly booking site for two nets (Left and Right). Only Admins and the Super Admin can use it.

**Cost: ₹0.** The website is hosted free on Vercel. The data is stored in a Google Sheet that you own, and a free
Google Apps Script attached to that Sheet saves the bookings and sends the monthly email. There is no server for
you to run or pay for: Google runs the script.

```
Phone (Admin)  ──►  Website on Vercel  ──►  Apps Script (free, by Google)  ──►  Your Google Sheet
```

---

## Step 1: Google Sheet and Apps Script (about 10 minutes)

1. Go to <https://sheets.new> (use the Google account that should own the data, i.e. yours). Name it **Cricket Nets**.
2. In the Sheet: **Extensions → Apps Script**.
3. Delete what is in `Code.gs` and paste in everything from [`apps-script/Code.gs`](apps-script/Code.gs). Click 💾 Save.
4. Click ⚙️ **Project Settings** → tick **Show "appsscript.json" manifest file in editor**. Go back to the editor, open
   `appsscript.json`, replace it with [`apps-script/appsscript.json`](apps-script/appsscript.json), and save.
   (This sets the time zone to India so the monthly email goes out at the right time.)
5. Go back to the Sheet tab and **reload the page**. A new menu **Cricket Nets** appears (it takes a few seconds).
6. **Cricket Nets → 1. Setup & create Super Admin.**
   - Google asks for permission the first time. Click *Continue*, choose your account, then *Advanced → Go to …
     (unsafe) → Allow*. ("Unsafe" only means Google hasn't reviewed your own script.)
   - Run the menu item again after allowing, and enter your Super Admin username, name, email and password.
   - This also switches on the monthly email.
7. In Apps Script: **Deploy → New deployment** → ⚙️ type **Web app**:
   - *Execute as*: **Me**
   - *Who has access*: **Anyone**
   - Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

> "Anyone" only means the website can reach the script. Every request still needs an Admin login.
> **Do not share the Google Sheet with anyone.** Admins only use the website.

## Step 2: Put the URL in the website

Open [`config.js`](config.js) and paste the URL:

```js
window.APP_CONFIG = {
  API_URL: 'https://script.google.com/macros/s/XXXXXXXX/exec'
};
```

## Step 3: Put it on Vercel (free)

**Option A: with GitHub (recommended, updates go live automatically)**
1. Push this folder to a new GitHub repository.
2. On <https://vercel.com> → **Add New → Project** → import the repository.
3. Framework preset: **Other**. Leave the build command empty. Click **Deploy**.

**Option B: from this computer**
```bash
cd ~/Documents/cricket-net-booking && npx vercel --prod
```

Open the Vercel link on your phone and log in as Super Admin.
Tip: in Chrome or Safari, use **Add to Home Screen** so it opens like an app.

## Step 4: Add your 2 Admins

Menu ☰ → **Manage admins → Add admin**: enter a name, username, email and a starting password, then send them to
each admin. They can change their password from ☰ → **Change my password**.

---

## How it works

| | |
|---|---|
| **Hours** | 4 AM – 12 AM (midnight), 1-hour slots (change in ☰ → Settings) |
| **Booking** | Left, Right or Both nets; one booking can cover several hours; no limit on how far ahead |
| **Date range** | Book the same net and time for many days at once (up to 180). A calendar shows each day: tap a day to remove it, or tap a weekday name (e.g. Sun) to remove all of those. Days already booked are shown in red and skipped. Cancelling offers "only this day" or "this day and all later days". |
| **Clashes** | Blocked by the server, so two admins can't book the same net and hour, even at the same moment |
| **Audit** | Every booking shows who booked it and when, plus who last edited it |
| **Cancel** | Removes the booking (cancelled bookings are not in the monthly sheet) |
| **Amount** | Filled in from the rate in Settings (Both nets = 2× the rate), and can be changed |
| **WhatsApp** | After saving, tap **WhatsApp** to send the customer a confirmation message |
| **Speed** | Each phone keeps a copy of the bookings a month at a time, so switching days, weeks and months is instant. The app opens straight away from that copy and refreshes it in the background. The server keeps a 10-minute cache too, so if you edit the Google Sheet by hand, the website shows it within 10 minutes. |
| **Sync** | Every phone refreshes every minute, and again whenever the app is reopened |

**Monthly email (automatic).** On the 1st of each month at about 1 AM, the script emails last month's bookings as an
Excel file to every admin, then deletes those rows from the Sheet. Future bookings stay. If a month is ever missed,
it goes out the next time the job runs.

**Test it any time:** in the Sheet, **Cricket Nets → Send this month to me**. On the website, the Super Admin can use
☰ → **Email this month's sheet to me**. Neither deletes anything.

## Who can do what

| | Super Admin | Admin |
|---|:-:|:-:|
| View, create, edit and cancel any booking | ✅ | ✅ |
| Add, edit and remove admins, reset their passwords | ✅ | ❌ |
| Settings (hours, rate, WhatsApp country code) | ✅ | ❌ |
| Email this month's sheet on demand | ✅ | ❌ |

Forgot the Super Admin password? Open the Sheet → **Cricket Nets → Reset Super Admin password**.
Only the owner of the Google Sheet can do this.

## Changing the code later

- **Website** (`index.html`, `app.js`, `style.css`): push to GitHub, and Vercel updates the site.
- **Apps Script** (`Code.gs`): paste the new code, then **Deploy → Manage deployments → ✏️ Edit → Version: New
  version → Deploy**. The URL stays the same.

## Free limits (more than enough for this)

The script can run thousands of times a day on a free Google account and send 100 emails a day.
Each booking takes about 1–2 seconds to save.

## Testing on this computer

```bash
node dev/server.js
```
Open <http://localhost:4321>. Test logins: `boss` / `boss123` (Super Admin) and `ravi` / `ravi123` (Admin).
This runs `Code.gs` against a fake in-memory Google Sheet, which is reset each time the server starts.
The `dev/` folder is not uploaded to Vercel.
