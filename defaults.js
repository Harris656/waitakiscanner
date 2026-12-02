// Starting settings for a new device only (used when it has no settings saved yet).
// After that, settings live on each device and are changed in Settings.
// Copied from product_weights.json and dryer_multipliers.json in the desktop program.
"use strict";

const DEFAULT_SETTINGS = {
  products: [
    { name: "Beef Liver", weight: 2500 },
    { name: "Calf Bone", weight: 2800 },
    { name: "Beef Heart", weight: 2800 },
    { name: "Beef Kidney", weight: 2500 },
    { name: "Beef Spleen", weight: 2600 },
    { name: "Beef Pancreas", weight: 2600 },
    { name: "Beef Prostate", weight: 2400 },
    { name: "Lamb Thymus", weight: 2300 },
    { name: "Beef Orchidic", weight: 2200 },
    { name: "Lamb Spleen", weight: 2500 },
    { name: "Beef Stomach", weight: 2400 },
    { name: "Beef Adrenal", weight: 2500 },
    { name: "Beef Intestine", weight: 2700 },
    { name: "Beef Brain", weight: 2500 },
    { name: "Beef Thyroid", weight: 2800 },
    { name: "Calf Thymus", weight: 2300 },
    { name: "Beef Lung", weight: 2400 },
    { name: "Hoki", weight: 2500 },
    { name: "GSM", weight: 2700 },
    { name: "Lamb Pancreas", weight: 2400 },
    { name: "Sheep Wool", weight: 2700 },
    { name: "Deer Blood", weight: 2400 },
    { name: "Beef Bone", weight: 2500 },
    { name: "Beef Trachea - Soluble", weight: 850 },
    { name: "Beef Trachea - Insoluble", weight: 1000 },
    { name: "Beef Scapula - Soluble", weight: 850 },
    { name: "Beef Scapula - Insoluble", weight: 1000 },
  ],
  // Kept as lists, not objects: JavaScript would move a number-like name such as "501"
  // to the front of an object. products: [] means the dryer can be used for any product
  dryers: [
    { name: "YM200", multiplier: 1, products: [] },
    { name: "TC201", multiplier: 1, products: [] },
    { name: "TC200", multiplier: 1, products: [] },
    { name: "TC100", multiplier: 0.5, products: [] },
    { name: "501", multiplier: 0.25, products: [] },
    {
      name: "C3",
      multiplier: 1,
      products: [
        "Beef Trachea - Soluble",
        "Beef Trachea - Insoluble",
        "Beef Scapula - Soluble",
        "Beef Scapula - Insoluble",
      ],
    },
    { name: "TD2", multiplier: 1, products: ["Beef Bone"] },
  ],
  overweightTolerance: 50,
  // Who gets the batch emails is set in the email service (apps-script/Code.gs), not here.
};
