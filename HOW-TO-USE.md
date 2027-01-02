# Rojey POS 2.10.0: how to use

Rojey POS 2.5 is a till program for Windows. It has its own database, so it keeps working when there is no internet. It sends everything to your website (pos.rojeycreamery.com) by itself when the internet is back. Nothing on the website needs to change.

## Files

| File | What it is |
|---|---|
| `RojeyPOS-Setup-2.5.0.exe` | Installer. Adds a desktop and Start menu shortcut and an uninstaller (Settings > Apps > Rojey POS). Use this on each till. |
| `RojeyPOS-Portable-2.5.0.exe` | Runs without installing, e.g. from a USB stick. It uses the same data as the installed copy. |
| `rojey-pos-v2-source.zip` | Source code. |

Installing 2.5 over any earlier version keeps your settings. Any orders that 1.x had not uploaded yet are uploaded by 2.5. **From 2.5 on, new versions install by themselves** (see *Updates*), so this is the last time you need to run the installer by hand.

## First time (needs internet once)

1. Open Rojey POS. The **Settings** screen opens.
2. Type the website address (`pos.rojeycreamery.com`) and click **Check**.
3. Pick the printers (see **Printers** below). Use **Test print** to check each one.
4. Click **Save**, then sign in with an email and password or a PIN. The app downloads the menu, prices, taxes, modifiers, kitchens, tables, waiters, customers and payment methods from the website.

The app also tries to match each kitchen to a Windows printer with the same name as the printer set on the website.

## Printers

Settings > **2. Printers** has one box for each place that prints:

- **Cashier: receipts and bills.** The receipt printer.
- **One box for each kitchen on the website**, for example **Kitchen** and **Cafe**. Each box appears by itself after the first sign-in, however many kitchens the website has. Pick the Windows printer for that kitchen. Each item on an order prints at its own kitchen the moment the order is placed.
- **Add another printer for …** puts a second (or third) printer in a kitchen's box. The same ticket then prints on each of them. The red **×** removes it.
- **Any other kitchen (default KOT printer).** Used for a kitchen that has no printer chosen.

The blue **Where things print** list underneath says in plain words where each ticket will go, and changes as you pick printers. Click **Save** when done.

## When a ticket does not print

If a KOT, receipt, bill or test print fails, a red **Printing failed** box appears at the top right with a short beep. It says which ticket, which printer and why (for example *offline*, *out of paper*, *jammed*, *not found*). It stays on screen until you close it.

- Fix the printer (switch it on, connect it, add paper), then press **Print again**.
- When Windows says the printer is offline, Windows usually keeps the ticket and prints it when the printer comes back. Press **Print again** only if it never comes out, so the kitchen does not get it twice.
- Every failure is also written to `rojey-pos.log`.

## Updates

New versions are published on GitHub (github.com/DERRO12/rojey-desktop, under *Releases*). Each till checks about every 10 minutes and downloads a new version in the background. The download is checked, so a broken download is never installed.

- The update **installs by itself**, no admin needed: at once when nobody is signed in, otherwise as soon as the till is idle (empty cart, no window open, nobody has touched it for a minute). The app opens again on its own and **the person who was signed in stays signed in**. Orders, settings and sign-ins are kept.
- **Admins** also see an **update button** (arrow-up icon) at the top of the POS screen. It has a green dot when a new version is ready. Click it to install now, or to check for a new version.
- To turn off automatic downloads, untick *Download new versions by themselves* in Settings > Updates.
- The portable copy does not update itself. Use the Setup file on tills.

## Taxes

Taxes (VAT) are **off** by default, so bills and receipts show no tax lines.

- An admin turns them on in **Settings > Taxes**, and ticks each tax to use (for example VAT). Taxes that are not ticked, such as CGST and SGST, are never added and never show on the bill.
- When an admin switches taxes on or off on the website, every till follows by itself within about 30 seconds.

## Customers

- The **customer box** next to the waiter: click it and type a name or a phone number to find a customer.
- **New** adds a customer (name, phone, email, delivery address). The pencil edits one. These follow the website permissions *Add Customer* and *Edit Customer*.
- A new customer is saved on this computer at once and on the website as soon as there is internet. Their orders wait until the website has the customer, so nothing is mixed up.
- A **Delivery** order needs a customer: the customer box opens by itself if none is chosen. The receipt shows the customer's phone number and delivery address.

## Who a sale belongs to

The person who **invoices** a bill owns the sale, as on the website. When one person signs out and another signs in and invoices the open bills, those sales go to the person now signed in: in the reports here, on the website and on the printed receipt. The sale time is the invoice time, so it falls in that person's shift. The waiter and the items stay as they were.

## Split bill

Like the website: select a running order and press **Split Bill** (or open *Order Details* > *Split Bill*).

1. Choose how many of each item go on this bill (**All** takes the whole line).
2. Press **Pay this bill** and take the payment. The bill gets its own number (the order's number + -01, -02...) and its receipt prints.
3. The rest stays on the order, and the split window opens again for the next bill.
4. When nothing is left, the order closes, here and on the website.

Items the kitchen already has are not sent to the kitchen again.

## Tills share orders directly (2.10.0)

Tills on the **same shop network** and the **same website and outlet** find each other by themselves and send running orders straight to each other, usually in well under a second, even with no internet. The website and the backup still get every order as before, and tills on another network still get them through the website.

- **Nothing to set up** when the tills have the backup server login (Settings > 6): they use it to recognise each other. Otherwise an admin opens **Settings > 7. Other tills on this network**, presses **Make a code** on one till, and types the same code on the others.
- **Windows firewall:** when Windows asks whether Rojey POS may use the network, press **Allow**. If tills do not find each other, press the firewall button in Settings > 7 and answer Yes (it needs an administrator of the computer). Some guest Wi-Fi networks keep computers apart; use the shop's normal network.
- The status button shows how many tills are connected, for example **2 tills**.
- **Paid, cancelled, split or changed** on one till shows on the others at once. An order paid on one till cannot be paid again on another.
- **Changed on two tills at the same moment:** the items of both are kept and the till says so. Open the order and check it. If one till cancelled it while another changed it, it stays open.
- A till that was off gets what it missed when it starts.
- Red **Own orders only** means this till has no other till to hear from and no cashier sign-in, so it sees only the signed-in person's orders. Sign in once on it as a cashier, or connect it to the other tills.

All the tills need 2.10.0 to share directly. Older versions keep working through the website.

## Deleting an order or a finished sale (admin)

Only a user with the role **Admin** can do this.

- **Running order:** select it and press **Cancel Order**, as before.
- **Finished sale:** open **Sales** and press **Delete** next to the sale.

It is taken off this till, the other tills, the website and every report. With no internet it goes from the till at once and from the website when the internet is back. **It cannot be undone.** The backup database keeps the sale marked as deleted, so it can still be looked up there.

Delete finished sales here, not on the website's own page: a sale deleted only on the website looks like a lost sale to the till that sold it, and that till sends it again (for 3 days).

## No sale is ever lost (2.8.0)

- **Every sale goes to two places at the same moment:** the main website and the backup database on your VPS. Each has its own queue, so one being slow or down never holds up the other. A sale waits on the till until each of them has it, and is retried every few seconds.
- **Proof check every 2 minutes.** The till asks the website and the backup database which of its paid sales from the last 3 days they really have. Any sale that is missing (deleted, *Reset daily sales*, a lost reply, a crash on the website) is sent again by itself, with the same order number, so it is never counted twice.
- **This till's own running orders are never dropped.** If the website stops listing an order placed on this till (table reset, merge, reset daily sales) and it was not paid there, the till keeps it open and sends it to the website again. Only paying or cancelling it closes it. Orders from other tills still close here when they are closed there.
- **Power cuts:** every order is written to the disk before the till says it is saved.
- **Updates wait for uploads.** A new version installs only when every sale and order change is on the website and the backup.
- The status button shows the number still waiting for the website, and a flag for the backup: **Backup (3)** = 3 waiting for the backup, red **Backup down** = it cannot reach the backup server, red **No backup** = the backup is not set up on this till (fix it in Settings > 6).
- Sales are cleared from the till after the kept days only when both the website and the backup have them.

## Backup server (admin)

Every sale and running order also goes **straight into the backup database** on your VPS (not through a website). The main website still gets everything exactly as before.

### From the website (2.9.0)

The logins are kept on the website, in **Setting > Backup Server** (only a user with the role Admin sees it). Each website has its own, so an arua till gets the `arua` database and a pos till gets `rojey_backup`.

1. Fill in that page once per website. On the VPS copies, `deploy/setup-db-sync-user.sh` fills it in by itself.
2. Sign in as an admin once on each till. The till takes the login from its website within about a minute, tests it, and starts sending. Later changes on that page arrive the same way.

A backup that works is never replaced by a login that does not. If the till's website address is changed, sales wait on the till until the new website's login arrives, so new sales never go into the old shop's database. (As before, the till also sends its paid sales of the last 3 days to the new address if they are missing there.) The website address must start with `https://`.

### By hand

If the website does not have that page yet, use **Settings > 6. Backup server** on the till. A login typed here stays until an admin presses **Get from website**. (A login typed on 2.8.0 or older follows the website by itself.)

1. Tick **Send every sale to the backup server too**.
2. SSH address `93.127.133.65`, SSH port `10087` (port 22 is closed from outside), tunnel user `rojeyapp` and its tunnel password. **Never the server's administrator password.**
3. Database address `127.0.0.1`, port `3306`, database name (`arua` for the arua till, `rojey_backup` for the pos till), database user `rojey_backup` and its password.
4. Press **Test connection**. It says how many tables and sales it found, or exactly what is wrong.
5. Press **Save backup server**. Sales already on the till are copied first, then every new sale within seconds.

Passwords are kept encrypted on the till; leave a password box empty to keep the saved one. The rows written are the same ones the website writes (sale, items, modifiers, payments, tables, stock used), so the website's own reports work on the backup database too. Orders made in a web browser on the main website do not pass through a till, so they are not copied.

The "Backup website address" of 2.7.3 and 2.7.4 is gone: tills that had it need the backup server set up as above.

## Reports

Press the chart button at the top of the POS. You get the website's reports inside the till: Z report, register, daily and monthly sales, detailed sales, food sales, food sales by category, modifiers, sales by cashier and by waiter, payment methods, order types, sales by hour, VAT, tips, service and delivery charges, customers, customer due, discounts, expenses, purchases and wastes. Filter by date and 24-hour time, cashier, waiter, order type and payment method, as on the website. Today, Yesterday and This month fill in the dates. Print prints the report. The screen refreshes every 20 seconds.

"Read from" picks where the numbers come from:
- **Backup server (all tills)**: the copy on your VPS. Fast, and works when the website is slow or down. If it does not answer, the till reads the same report from the website, then from this computer, and says so.
- **Website (online)**: the website's own report page, read with the signed-in person's website sign-in. Shows the web POS sales too, exactly as the website shows them.
- **This computer**: only this till's sales (kept for the days set in Settings).

The backup database is used only for report data. Menu, users, permissions, orders and syncing still come from the website, as before.

**Who sees what.** Exactly the person's role on the website (Role there). Admins see every report. Anyone else sees only the reports their role has on the website, as on the website. A role with no report gets no Reports button.

**Real-time.** A change to a role on the website reaches the till within about 30 seconds without signing out: buttons and the Reports list change on their own. A till switch the role does not have on the website is not allowed on the till either.

**Orders in real time.** Running orders go to the website and the backup as soon as they are placed, changed, printed (KOT/bill), cancelled or paid, not only when paid. Running orders from other tills and the web POS come in through the website every 2.5 seconds, on any network, even while this till is uploading.

## Sales of all tills (admin)

The **Sales** screen opens on **All tills (website)**: every sale from every till and the website, with who sold it. Filter by **person**, and by **date and time to the minute** (24-hour). It refreshes by itself every 15 seconds. Sales on this till that have not reached the website yet show as *This till, waiting to upload*. Choose **This computer** to see only this till's sales (also offline).

Running orders from every till show on the left for everyone, as before (the till also asks with a cashier sign-in saved on it, so sign in once as a cashier on each till).

## Printer status

After signing in, the till checks every printer it uses: the receipt printer and each kitchen's printers. If all are fine you see *Printers ready*; if one is off, unplugged, out of paper or missing, a window lists them. The **printer icon** at the top shows the list any time (a red dot means a problem). Kitchens come from the website's settings: a kitchen added there appears here by itself and uses the default KOT printer until you pick one in Settings.

## Giving an order to someone else

When the person who took an order signs out, or another waiter takes over a table:

1. Double-click the order.
2. Press **Assign to…**.
3. Pick the person; you can type to search.

A waiter becomes the order's waiter; anyone else becomes the person in charge of it. Tick *Also the other … orders* to move all of that person's running orders at once. The website gets the change straight away.

## Screen size

- **Ctrl +** makes everything bigger, **Ctrl −** smaller, and **Ctrl 0** goes back to normal, as in a browser. **Ctrl + mouse wheel** works too.
- The size is remembered for next time.
- On the first start, a very large screen starts a bit bigger by itself.
- The screen fits itself to the window, from a small 800 × 540 screen up to large monitors, so all buttons stay visible.

## Signing in

**Login log.** Signing in on the till writes the same login row on the website as signing in there, and **signing out on the till also signs out on the website**, so the website's login log shows the time out. If orders are still waiting to upload, the website sign-out waits until they are up. To pick up role changes within about 30 seconds, the till renews its website sign-in in the background, which can add extra login rows.

- **Email & Password** or **PIN** (the 4-digit login PIN set on the website). The PIN signs in as soon as the 4th digit is typed.
- With internet, the website checks the sign-in, so a new or changed password or PIN works at once.
- With no internet, anyone who has signed in on this till before can sign in again with the same password or PIN. A person who has never signed in on this till needs internet the first time.

## Selling

The screen is laid out like the website POS:

- **Left:** running orders and the order buttons (Modify Order, Order Details, KOT reprint, Invoice, Bill, Cancel Order).
- **Middle:** the cart.
- **Right:** the menu.

Actions:

- **Waiter:** the waiter box lists only people whose role on the website is *Waiter*. Click it and type part of a name to find the waiter; **Enter** picks the first match.
- **Place Order:** a **waiter** must be chosen first, and a **Dine In** order needs a **table** (the table screen opens by itself if none is chosen). It saves the order as running. The **KOT prints straight away**, and each item goes to its own kitchen's printer. If you later add items and press **Update Order**, only the new items print.
- **Direct Invoice:** takes the payment (more than one payment method is allowed, and change is worked out) and prints the receipt. Any items the kitchen has not had yet also print as KOT.
- **Bill:** prints a bill and keeps the order running.
- **KOT (left side):** reprints. It asks which items to reprint and marks them "(REPRINT)".
- **Table, Waiter, Customer** and **%** (discount, service charge, tips) work as on the website.
- Typing in the search box and pressing **Enter** adds the item when only one item matches.
- **Search orders** (top of the running orders, or **F4**): type an order number, table, waiter or customer. **Enter** picks the first order found; **Esc** or the **×** clears the search.
- **Print last invoice** (printer icon at the top, or **F8**) prints the last paid sale again. It works only when the person's role has *Print Last Invoice* on the website.

## Running orders on the left

- Each card shows the **table** (or Take Away / Delivery) and the **waiter** at the top, then the order number, customer and total, so you can scroll and read them quickly.
- **Double-click** a card to see the order details: the items, the total and the kitchen tickets (KOT) printed for it, with buttons to modify or invoice it.
- **Everyone signed in on this till sees every running order**, whoever placed it. A waiter can only change their own orders.
- An order leaves the list only when it is paid (here, on the website or on another till) or cancelled. It never disappears because a different person signs in. Orders placed on the website by someone else show here once a **cashier** has signed in on this till at least once, because on the website only cashiers can see everyone's running orders.

## Tables

The **Table** button opens the same table screen as the website. It shows:

- The areas on the left, and the floor plan and table pictures exactly as drawn on the website.
- A busy table in the website's "ordered" colours, with the table name, the waiter and the order number.

How to use it:

- Tap a **free table** to use it for the order in the cart.
- Tap a **busy table** to pick its order, or press **New order on …** to start another order on the same table. The box on the left shows its order number, waiter and total. Then press **Invoice**, **Modify Order**, **Bill** or **Cancel Order**. A double-tap on a busy table opens its order straight away.
- **Reset Table** takes the table off the current order.

Running orders on the left are listed **newest first**. Each one shows its order number, table, order type, customer, waiter, time and total. An order placed in the last two minutes has a green mark.

## Permissions (same as the website)

Changes an admin makes to a role on the website reach the till within about 30 seconds, without signing out or reinstalling.

Each person gets the POS permissions of their role on the website. The website's role names for them are:

- Place Order
- Direct Invoice
- Invoice
- Bill
- Cancel Order
- Modify Order
- Discount
- Charge
- Tips
- Remove items already sent to the kitchen
- KOT
- Print Last Invoice

An action the role does not have is refused with a message. Admins can do everything.

**Waiter** accounts work as on the website:

- They cannot take payment, print bills or KOT, or cancel orders.
- They are always the waiter on their own orders.
- They see only their own running orders.

Their orders still print in the kitchen from this till.

Permission changes made on the website (for example taking away *Print Last Invoice*) reach the till by themselves within about 30 seconds while it is online, and at the latest at the next sign-in. The till keeps the last permissions it got, so the same rules apply offline.

## Internet and uploading

The status button at the top shows **Online** or **Offline**, plus the number of orders still waiting to upload.

- Paid sales are uploaded within a few seconds. Each sale is uploaded under the cashier who took it. If the register is closed on the website, the app opens it by itself (opening balance 0). You can turn this off in Settings.
- With no internet, sales are saved on this computer for as long as needed (days if necessary). They upload by themselves when the internet comes back. Closing the app or restarting the computer does not lose them.
- An order is never uploaded twice. The website matches orders by order number.
- **Running orders** are shared with the website, so other tills and the kitchen screen see them. Orders placed on other tills or on the website appear on this till within about 3 seconds, and the table screen updates too. **An order changed on the website or another till updates here too**, including orders that were placed on this till. An order paid or cancelled elsewhere disappears from this till.
- **Website changes** (menu, prices, tables and floor plans, users, permissions, payment methods) arrive by themselves within about 30 seconds, with nothing to click. The cloud icon fetches them at once.
- **Everything is kept on this computer**: every order, payment and a copy of every kitchen ticket (KOT). Once the website has confirmed an uploaded order, it and its KOT copies are cleared after the number of days set in Settings (**12 days** by default). Running orders and orders still waiting to upload are never cleared.
- The two buttons at the top right do this now: the red one gets running orders, and the green one uploads.
- **The green sync button (F9) is for everyone**, cashiers too. It sends **every** waiting order, not just some, and then says *All orders are on the website* or how many are still waiting and why. You normally never need it: orders go up by themselves within seconds.
- **2.6.1:** if the website refuses a sign-in for a moment (busy or restarting), the till tries again by itself a minute later. Before 2.6.1 such orders waited until someone signed in or an admin pressed sync. If a seller's own sign-in keeps failing, the order goes up with another saved sign-in so it is never stuck, and it is sent again under the seller once their sign-in works.

## If the website address changes or the site is down

- While the website is down, keep selling. Everything waits on the till.
- If the address changes, an admin opens **Settings** (gear icon, or Ctrl+,), types the new address and clicks **Save**. Waiting orders then upload to the new address. The menu and users download from the new address the next time someone signs in with internet, or when you click the cloud icon (download now).

## Admin only

- **Settings** (gear icon / Ctrl+,)
- **Sales on this computer** (list icon / F3): filter by date and 24-hour time (for example 08:00 to 21:30), or use the Today, Last 24 hours and All buttons. It shows the totals, what is waiting to upload, and a **Reprint** link for each sale.

## Keys

| Key | Action |
|---|---|
| F2 | POS |
| F3 | Sales (admin) |
| F9 | Sync now |
| F5 | Reload |
| F4 | Search running orders |
| F8 | Print last invoice |
| F11 | Full screen |
| Ctrl + / Ctrl − / Ctrl 0 | Bigger / smaller / normal size |
| Ctrl+Q | Quit |
| Ctrl+, | Settings (admin) |

The sign-out icon (top left) signs out at once. Closing the window closes the app at once, and nothing waiting is lost.

## Data folder

Settings > **Open the data folder** shows these files:

- `rojey-pos.db`: the database
- `rojey-pos.log`: the log, useful if something does not upload
- `config.json`: settings
- `secure.bin`: saved sign-ins, encrypted by Windows

When uninstalling, it asks whether to delete this folder too; the default answer No keeps it. Only delete it when the status button shows nothing waiting to upload.

---
Designed by Derrick Mugooba · Mauzo Books · 0755933629
