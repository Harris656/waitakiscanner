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
- Duplicates are refused. Cartons can be removed by tapping them or by scanning them.
  Weights can be added by hand.
- **Finish batch & email** opens the email app with the summary filled in, addressed to
  the people listed in Settings. The operator presses Send.
- Settings: products and their weights, dryers (multiplier and products), overweight
  allowance, who the emails go to, device name, dark/light colours.
- History of finished batches on that device, which can be emailed again.

Not included (on purpose): ME/ED numbers, inbound pallets and pallet labels, PDF reports.
Scanning a pallet label shows a message asking for the cartons to be scanned instead.

## Files

| File | What it does |
|---|---|
| `index.html`, `style.css` | The screens. Colours match the desktop program's `theme.py`. |
| `app.js` | Everything the app does: scanning, totals, settings, history, email, camera. |
| `gs1.js` | Reads the weight from GS1-128 barcodes, and `calculateTargetWeight`. A port of `gs1.py`; keep the two in step. |
| `defaults.js` | **Starting settings for a new device only.** After that, settings live on each device. |
| `sw.js` | Service worker: keeps a copy of the app on the device so it works offline. |
| `manifest.webmanifest`, `icons/` | Lets Android install it with a name and icon. Icons are drawn by `setup/make_icon.py`. |
| `tests/test.html` | Automated checks (see Testing). Don't upload this folder to the web host. |

## Putting it on a web host (once)

The app has to be on an **https://** web address: Android only allows installing apps
and using the camera from secure addresses. Any web host that serves plain files works.
Upload everything in this folder **except `tests/`**:

- **Company website / IT:** ask for a folder such as `https://<company site>/scanner/`.
- **GitHub Pages** (free): put these files in a repository and turn on Pages. Note that the
  files are public, including the email address in `defaults.js`. (Pages from a private
  repository needs a paid GitHub plan.)
- **Netlify Drop** (free): drag the folder onto app.netlify.com/drop.

## Setting up a device

1. Open the web address in **Chrome**.
2. Chrome menu (⋮) → **Add to Home screen** (or **Install app**).
3. Open it from the home screen. Go to **Settings → General** and fill in the **device
   name** (so emails show which device sent them). Check the email address.
4. Tap **Camera** once and allow camera access, if the camera will be used.
5. The device needs an email app with an account signed in (Gmail or Outlook) for
   **Finish batch & email** to work.

**Hardware scanners** must be set to keyboard output and press **Enter** after each scan
(on Zebra devices: DataWedge → Keystroke output, with the Enter key added). The on-screen
keyboard stays hidden when the scan box is tapped, so it doesn't cover the screen.

## Updating

Copy the changed files to the web host. Devices download the new version in the
background the next time the app is opened, and use it the time after that: open the app,
close it, open it again. If files are added or removed, also change `CACHE` in `sw.js`
(e.g. `-v1` → `-v2`) and add new files to its `FILES` list.

`defaults.js` only affects devices that have never been set up. To change the targets on
devices already in use, change them in Settings on each device.

## Where the data is

Each device keeps its own settings, current batch and history (the last 200 batches) in
Chrome's storage for that web address. Nothing is shared between devices. **Uninstalling
the app or clearing Chrome's data for the site deletes them**, so batches should be
emailed when they're finished.

## Testing

From this folder: `python -m http.server 8765 --bind 127.0.0.1`, then open
`http://127.0.0.1:8765/tests/test.html` in Chrome. It checks barcode reading, the target
weight rule, and drives the app (scans, duplicates, removing, clear, finish & email,
settings). It wipes the app's saved data for that address, so it refuses to run anywhere
except localhost.

To try the app on a computer, open `http://127.0.0.1:8765/` and type barcodes into the scan
box followed by Enter. Chrome's device toolbar (F12, then Ctrl+Shift+M) shows phone sizes.

Check by hand on a real device after changes: scanning with the scanner and the camera,
Back gesture, the email opening with the right address, and installing to the home screen.

Ideas for later: email automatically without pressing Send (needs a small mail service on
a server), a PIN on Settings, attaching a CSV.
