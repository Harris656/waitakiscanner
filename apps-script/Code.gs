// Pallet Scanner Lite email service (Google Apps Script).
//
// The Android app sends each finished batch here; this script emails it from the Gmail
// account it belongs to, with the CSV attached. Setup steps are in android-lite/README.md.
//
// After changing anything here: Deploy > Manage deployments > edit (pencil) >
// Version: New version > Deploy. That keeps the same web address.

// Who gets the emails. Separate several addresses with commas. Set here rather than in
// the app, so anyone who finds this script's address can only ever email these people.
var SEND_TO = "harris@waitakibio.co.nz";

// Must match `key` in the app's config.js.
var SECRET = "44Shm5XIb5KHhEDG6N9f6RNI";

var MAX_CSV_CHARACTERS = 2000000;
var MAX_BODY_CHARACTERS = 200000;

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    if (data.key !== SECRET) return reply_({ ok: false, error: "wrong-key" });

    var problem = checkPayload_(data);
    if (problem) return reply_({ ok: false, error: problem });

    // One at a time, and each batch only once: if the app didn't hear back the first
    // time (network dropped) it sends again, and that shouldn't make a second email.
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var cache = CacheService.getScriptCache();
      var seenKey = "sent:" + data.id;
      if (!data.resend && cache.get(seenKey)) return reply_({ ok: true, duplicate: true });

      MailApp.sendEmail({
        to: SEND_TO,
        subject: data.subject,
        body: data.body,
        name: "Pallet Scanner Lite",
        // The byte order mark (﻿) makes Excel read the file as UTF-8
        attachments: [Utilities.newBlob("﻿" + data.csv, "text/csv", data.filename)],
      });
      cache.put(seenKey, "1", 21600); // remembered for 6 hours (the most allowed)
    } finally {
      lock.releaseLock();
    }
    return reply_({ ok: true });
  } catch (err) {
    // e.g. the daily email limit was reached: the app keeps the batch and tries later
    return reply_({ ok: false, error: String(err && err.message || err) });
  }
}

// Opening the web address in a browser shows this, to check it's deployed
function doGet() {
  return reply_({ ok: true, service: "Pallet Scanner Lite email service" });
}

function checkPayload_(data) {
  var isText = function (v, max) { return typeof v === "string" && v.length > 0 && v.length <= max; };
  if (!isText(data.id, 100)) return "Missing batch id.";
  if (!isText(data.subject, 250)) return "Missing or too long subject.";
  if (!isText(data.body, MAX_BODY_CHARACTERS)) return "Missing or too long email text.";
  if (!isText(data.csv, MAX_CSV_CHARACTERS)) return "Missing or too large CSV.";
  if (!isText(data.filename, 150) || !/^[\w .()-]+\.csv$/.test(data.filename)) return "Bad file name.";
  return null;
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
