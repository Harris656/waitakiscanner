// Reading the net weight out of GS1-128 carton barcodes.
// A straight port of gs1.py from the desktop program: keep the two in step.
//
// A GS1-128 barcode is a chain of Application Identifiers (AIs), e.g.
//   01 09412345678901   3102 001234   10 BATCH42
//   GTIN               net weight    batch number (2 decimals => 12.34 kg)
// We walk the AIs in order so we only ever read the real weight field. The old
// "find 310 anywhere" search is only a fallback (it could read a weight out of the GTIN).
"use strict";

const GS1 = (() => {
  const GS = "\x1d"; // FNC1 separator sent after variable-length fields
  const SYMBOLOGY_PREFIXES = ["]C1", "]e0", "]d2", "]Q3"]; // optional scanner prefixes

  // First two digits of an AI -> [digits in the AI, data length or null if variable]
  const AI_TABLE = {
    "00": [2, 18], "01": [2, 14], "02": [2, 14], "03": [2, 14], "04": [2, 16],
    "11": [2, 6], "12": [2, 6], "13": [2, 6], "15": [2, 6], "16": [2, 6], "17": [2, 6],
    "20": [2, 2],
    "31": [4, 6], "32": [4, 6], "33": [4, 6], "34": [4, 6], "35": [4, 6], "36": [4, 6],
    "41": [3, 13],
    "10": [2, null], "21": [2, null], "22": [2, null], "30": [2, null], "37": [2, null],
    "24": [3, null], "25": [3, null], "40": [3, null], "42": [3, null], "71": [3, null],
    "39": [4, null], "43": [4, null], "70": [4, null], "72": [4, null],
    "80": [4, null], "81": [4, null], "82": [4, null],
  };
  for (let n = 90; n < 100; n++) AI_TABLE[String(n)] = [2, null];

  const isDigits = (s) => /^\d+$/.test(s);

  /** Split a barcode into {AI: value}. Throws if it can't be parsed. */
  function parse(barcode) {
    let data = barcode.trim();
    for (const prefix of SYMBOLOGY_PREFIXES) {
      if (data.startsWith(prefix)) { data = data.slice(prefix.length); break; }
    }
    const fields = {};
    let i = 0;
    while (i < data.length) {
      if (data[i] === GS) { i++; continue; }
      const spec = AI_TABLE[data.slice(i, i + 2)];
      if (!spec) throw new Error(`Unrecognised Application Identifier at position ${i}`);
      const [aiLen, dataLen] = spec;
      const ai = data.slice(i, i + aiLen);
      if (ai.length < aiLen || !isDigits(ai)) {
        throw new Error(`Malformed Application Identifier at position ${i}`);
      }
      const start = i + aiLen;
      let end;
      if (dataLen === null) { // variable length: runs to the next separator or the end
        end = data.indexOf(GS, start);
        if (end === -1) end = data.length;
      } else {
        end = start + dataLen;
        if (end > data.length) throw new Error(`Barcode is too short for AI ${ai}`);
      }
      fields[ai] = data.slice(start, end);
      i = end;
    }
    return fields;
  }

  function weightFromField(ai, value) {
    const decimals = Number(ai[3]);
    if (decimals > 5 || value.length !== 6 || !isDigits(value)) return null;
    return Math.round((Number(value) / 10 ** decimals) * 100) / 100;
  }

  function legacySearch(barcode) {
    let start = barcode.indexOf("310");
    while (start !== -1) {
      const ai = barcode.slice(start, start + 4);
      const value = barcode.slice(start + 4, start + 10);
      if (ai.length === 4 && isDigits(ai[3])) {
        const weight = weightFromField(ai, value);
        if (weight !== null) return weight;
      }
      start = barcode.indexOf("310", start + 1);
    }
    return null;
  }

  /** Net weight in kg (AI 310n), or null if there isn't one. */
  function extractWeight(barcode) {
    let fields = {};
    try { fields = parse(barcode); } catch { fields = {}; }
    for (const [ai, value] of Object.entries(fields)) {
      if (ai.startsWith("310")) return weightFromField(ai, value);
    }
    // Fallback for labels the parser doesn't understand (e.g. separators stripped).
    return legacySearch(barcode);
  }

  /** Barcode text for showing on screen / in the email (separators removed). */
  const display = (barcode) => (barcode || "").split(GS).join("");

  /** GS1 check digit: the last digit makes the weighted sum (3,1,3,1… from the right)
   *  a multiple of 10. */
  function checkDigitOk(digits) {
    const body = digits.slice(0, -1);
    let sum = 0;
    for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
  }

  /** False if the barcode starts with an SSCC (00) or GTIN (01/02) whose check digit is
   *  wrong, which means it was misread. Only used for camera reads: the camera can
   *  misread part of a long barcode, which a handheld scanner doesn't. */
  function checkDigitsOk(barcode) {
    let data = barcode.trim();
    for (const prefix of SYMBOLOGY_PREFIXES) {
      if (data.startsWith(prefix)) { data = data.slice(prefix.length); break; }
    }
    const match = /^00(\d{18})/.exec(data) || /^0[12](\d{14})/.exec(data);
    return match ? checkDigitOk(match[1]) : true;
  }

  return { parse, extractWeight, display, checkDigitsOk, GS };
})();

/** Base weight x dryer multiplier, rounded down to a whole kg.
 *  Rounded to 6 decimals first because floating-point maths can land just under a
 *  whole number (100 x 1.15 = 114.99999999999999), which would give 114 not 115. */
function calculateTargetWeight(productWeight, multiplier) {
  return Math.floor(Number((productWeight * multiplier).toFixed(6)));
}
