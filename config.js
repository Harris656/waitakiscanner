// Where finished batches are sent to be emailed: the Google Apps Script web app that
// sends the email from the Gmail account (see apps-script/Code.gs and README.md).
// The same for every device: change it here and upload this file to the web host.
"use strict";

const EMAIL_SERVICE = {
  // The web app address from Apps Script: Deploy > Manage deployments. Ends in /exec.
  url: "https://script.google.com/macros/s/AKfycbxbSFO5FTxZUyfsFTWZKaoEBnkAkt9u4JN_MnJtdZub6PydqU-KkAhtyKBkDkUPqoieNQ/exec",
  // Must match SECRET in the script. It only stops strangers using the script: anyone can
  // read this file, but the script will only ever email the addresses set inside it.
  key: "44Shm5XIb5KHhEDG6N9f6RNI",
};
