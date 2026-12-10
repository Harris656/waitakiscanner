# Pallet Scanner Lite (Android)

A cut-down version of Pallet Scanner for Android phones and tablets. It's a web app:
it's opened once from a web address in Chrome, installed to the home screen, and from
then on it opens and works like a normal app, **including with no network**.

What it does:

- Choose a dryer and product; the target weight is worked out automatically
  (product weight × dryer multiplier, rounded down, the same rule as the desktop program).
  Dryers limited to certain products only offer those products.
- Scan cartons with a scanner that acts as a keyboard (built-in scanner on a rugged device,
  or a Bluetooth scanner), or with the camera. Shows the total against the target:
  underweight / target reached / overweight.
- ME and ED numbers are typed (or scanned) into boxes on the batch screen. Each carton
  records the numbers in the boxes when it's scanned, the same as the laptops. The boxes
  keep their numbers for the next batch. If a carton is scanned while the cursor is still
  in an ME/ED box, it's added as a carton and the number is put back.
- Each carton in the list shows its ME and ED numbers. **Totals by ME/ED number** (cartons
  and weight for each combination) are shown as you go, worked out from the cartons on the
  list, so removing or clearing cartons takes them off. The row for the numbers in the boxes
  is marked with a blue bar.
- Duplicates are refused. Cartons can be removed by tapping them or by scanning them.
  Weights can be added by hand.
- **Finish batch** emails the batch automatically: one formatted email (result, batch
  details, the source breakdown and every carton, in tables) with two CSVs attached:
  - **Scan Summary** `<product> <date time>.csv`: one row per carton, the same columns as
    the laptops' CSV;
  - **Source Breakdown** `<product> <date time>.csv`: cartons and weight for each ME/ED
    combination.

  The time is in the file names so two batches of the same product on one day don't
  overwrite each other. If there's no network, the batch waits and is sent as soon as the
  device is back online.
- Settings: products and their weights, dryers (multiplier and products), overweight
  allowance, device name, dark/light colours, and a **Send a test email** button.
- History of finished batches on that device, showing whether each was emailed, with
  **Send now** / **Email again**.

Not included (on purpose): inbound pallets and pallet labels, PDF reports.
Scanning a pallet label shows a message asking for the cartons to be scanned instead.

## How the emails work

```
Android app  --(batch, over the internet)-->  Google Apps Script in a Gmail account
             --(email with 2 CSVs attached)--> your Outlook inbox
             --(Power Automate)-->             CSVs saved in OneDrive / SharePoint
```

A web app can't send email by itself, so a small script in a Gmail account does it.
The app sends the batch to the script's web address; the script checks a secret code and
emails it **only to the addresses written in the script** (so someone who found the
address couldn't use it to email anyone else). Power Automate then saves the attachments.

## Files

| File | What it does |
|---|---|
| `index.html`, `style.css` | The screens. Colours match the desktop program's `theme.py`. |
| `app.js` | Everything the app does: scanning, totals, settings, history, sending, camera. |
| `gs1.js` | Reads the weight from GS1-128 barcodes, and `calculateTargetWeight`. A port of `gs1.py`; keep the two in step. |
| `config.js` | The email script's web address and secret code. The same for every device. |
| `defaults.js` | **Starting settings for a new device only.** After that, settings live on each device. |
| `sw.js` | Service worker: keeps a copy of the app on the device so it works offline. |
| `manifest.webmanifest`, `icons/` | Lets Android install it with a name and icon. Icons are drawn by `setup/make_icon.py`. |
| `apps-script/Code.gs` | The email script, pasted into Google Apps Script. Not uploaded to the web host. |
| `tests/test.html` | Automated checks (see Testing). Not uploaded to the web host. |

## 1. Setting up the email script (once)

1. Sign in to the Gmail account that will send the emails. (A new account just for this
   is tidiest, e.g. one called "pallet scanner".)
2. Go to **script.google.com** → **New project**. Name it "Pallet Scanner Lite email".
3. Delete what's in the editor and paste in everything from `apps-script/Code.gs`.
   Check `SEND_TO` at the top (who gets the emails; separate several with commas).
   `SECRET` already matches `config.js`; leave it, or change both to the same new code.
   Save (Ctrl+S).
4. **Deploy → New deployment** → the cog → **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone** (the app has no Google sign-in; the secret code protects it)
   - **Deploy**, then **Authorise access** and choose the Gmail account. Google warns that
     the app isn't verified, because you wrote it: **Advanced → Go to … (unsafe)** → **Allow**.
5. Copy the **Web app URL** (ends in `/exec`) into `url` in `config.js`.
6. Check: open that URL in a browser. It should show
   `{"ok":true,"service":"Pallet Scanner Lite email service","version":2}`.

**Version 2 of the script** (app version 1.5 and later) sends both CSVs in one formatted
email. If the app says *"The email script needs updating"*, the script is still version 1:
paste in the new `Code.gs` and deploy a new version as below. Batches wait on the device
until then, and nothing is lost. Version 2 still accepts batches from older app versions.

**Changing the script later** (e.g. adding a recipient): edit it, save, then
**Deploy → Manage deployments** → pencil → Version: **New version** → **Deploy**. That keeps
the same URL. ("New deployment" would make a new URL, which would then need putting in
`config.js`.)

Limits: a free Gmail account can send about 100 emails a day from a script; Google Workspace
accounts more. If the limit is reached, batches wait on the device and are sent later.

## 2. Saving the CSVs with Power Automate (once)

At **make.powerautomate.com**, signed in with your work account:

1. **Create → Automated cloud flow**. Name it "Save Pallet Scanner CSVs". Trigger:
   **When a new email arrives (V3)** (Office 365 Outlook) → **Create**.
2. In the trigger (show advanced options):
   - Folder: **Inbox**
   - From: the Gmail address
   - Subject Filter: `Batch:` (test emails don't start with this, so they aren't saved)
   - Include Attachments: **Yes**; Only with Attachments: **Yes**
3. **New step → Create file** (OneDrive for Business, or SharePoint for a shared folder):
   - Folder Path: e.g. `/Pallet Scanner/Batches`
   - File Name: **Attachments Name** (from the dynamic content)
   - File Content: **Attachments Content**
   Power Automate puts this inside an **Apply to each** automatically; that's fine.
4. Optional: **Move email (V2)** with Message Id → a "Pallet Scanner" folder, to keep the
   inbox tidy.
5. **Save**, then finish a test batch in the app and check both files appear.

These are all standard connectors, so no premium licence is needed. Each batch email has two
files, e.g. `Scan Summary Beef Bone 2026-12-11 09-48-42.csv` (every carton) and
`Source Breakdown Beef Bone 2026-12-11 09-48-42.csv` (ME/ED totals).

To save the two kinds in different folders: inside the **Apply to each**, add a
**Condition**: Attachments Name *starts with* `Source Breakdown`. Put a **Create file** for
that folder under **If yes**, and one for the Scan Summaries under **If no**.

If the emails don't arrive, check Junk: mark the Gmail address as safe, or ask IT to allow it.

## 3. Putting the app on a web host (once)

The app has to be on an **https://** web address: Android only allows installing apps
and using the camera from secure addresses. Any web host that serves plain files works.
Upload everything in this folder **except `tests/` and `apps-script/`**:

- **Company website / IT:** ask for a folder such as `https://<company site>/scanner/`.
- **GitHub Pages** (free): put these files in a repository and turn on Pages. The files
  are public; that's acceptable (the secret code only stops strangers using the script,
  which can only email the addresses inside it), but a private host is better.
- **Netlify Drop** (free): drag the folder onto app.netlify.com/drop.

## 4. Setting up a device

1. Open the web address in **Chrome**.
2. Chrome menu (⋮) → **Add to Home screen** (or **Install app**).
3. Open it from the home screen. Go to **Settings → General**, fill in the **device name**
   (it's in the emails and the CSV file name), and press **Send a test email**.
4. Tap **Camera** once and allow camera access, if the camera will be used.

**Camera scanning** is slower than a scanner on purpose: a barcode only counts once it has
been read exactly the same three times (about half a second of holding still), its product
number's check digit must be right, and only the barcode inside the box is read. A barcode
stays ignored while it's in view, so it's never counted twice. If it won't read, use
**Zoom in** and hold the phone further back (phones can't focus closer than about 10 cm),
or **Light on** in dim areas.

**Zebra CS6080 scanners:** Settings → General shows Zebra's setup code. Scan it with the
scanner to put it on the right settings so it can connect (tap the code to make it bigger).
It's a copy of Zebra's code, square by square, including the hidden "reader programming"
flag that marks it as a settings code: if it ever needs changing, replace it the same way
rather than making a new code from its text.

**Hardware scanners** must be set to keyboard output and press **Enter** after each scan
(on Zebra devices: DataWedge → Keystroke output, with the Enter key added). The on-screen
keyboard stays hidden when the scan box is tapped, so it doesn't cover the screen.

## Updating

Copy the changed files to the web host. Devices download the new version in the
background the next time the app is opened, and use it the time after that: open the app,
close it, open it again. If files are added or removed, also change `CACHE` in `sw.js`
(e.g. `-v2` → `-v3`) and add new files to its `FILES` list.

`defaults.js` only affects devices that have never been set up. To change the targets on
devices already in use, change them in Settings on each device.

## Where the data is

Each device keeps its own settings, current batch and history (the last 200 batches) in
Chrome's storage for that web address. Nothing is shared between devices. **Uninstalling
the app or clearing Chrome's data for the site deletes them**, including batches still
waiting to be emailed (the History button shows "(n to send)" while any are waiting).

## Testing

From this folder: `python -m http.server 8765 --bind 127.0.0.1`, then open
`http://127.0.0.1:8765/tests/test.html` in Chrome. It checks barcode reading, the target
weight rule, the email script (against stand-ins for Gmail), and drives the app: scans,
duplicates, removing, clear, finishing with and without network, the CSV, settings. It
wipes the app's saved data for that address, so it refuses to run anywhere except localhost.

To try the app on a computer, open `http://127.0.0.1:8765/` and type barcodes into the scan
box followed by Enter. Chrome's device toolbar (F12, then Ctrl+Shift+M) shows phone sizes.

Check by hand on a real device after changes: scanning with the scanner and the camera,
the Back gesture, an email arriving with its CSV (and saved by Power Automate), finishing a
batch in flight mode then turning the network back on, and installing to the home screen.

Ideas for later: a PIN on Settings.
