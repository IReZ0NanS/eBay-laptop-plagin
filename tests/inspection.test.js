"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../core.js");
require("../description-text.js");
require("../inspection.js");

const Text = globalThis.EbayLaptopDescriptionText;
const Inspection = globalThis.EbayLaptopInspection;

function inspectText(text, title = "") {
  const blocks = Text.fromText(text);
  return Inspection.inspect([
    { kind: "title", label: "Назва", text: title },
    { kind: "description", label: "Опис", text: Text.toText(blocks), blocks }
  ]);
}

function check(text, key, title) {
  return inspectText(text, title).checks.find(item => item.key === key);
}

test("extracts useful facts from the seller description", () => {
  const info = Inspection.sellerInfo(Text.fromText(`
Condition: This unit has very little wear with only very few scratches on it. The unit is fully functional — keyboard, trackpad, touchscreen, hinge, and fingerprint reader all work properly, and the display shows no cracks or dead pixels. Battery is in decent shape — battery report shows 90%. Boots cleanly into a freshly installed Windows 11 Home.

Specifications:
Processor: AMD Ryzen 5 7535U – 6 cores / 12 threads, up to 4.6 GHz Boost, 16 MB total cache (Rembrandt)
Graphics: AMD Radeon 600M series (integrated)
Memory: 8 GB LPDDR5 (Quad-channel)
Storage: 512 GB WD NVMe SSD
Display: 16" touchscreen, 360° convertible hinge
Operating System: Windows 11 Home, build 26200 (clean install, at OOBE)
BIOS: LCCN25WW (04/30/2025)

What's included:
Lenovo Yoga 7 16" laptop
Original power cord

What's not included:
No box, no manuals, no recovery media
`));
  const spec = key => info.specs.find(item => item.key === key).value;
  assert.match(info.condition.join(" "), /fully functional/i);
  assert.match(info.battery.join(" "), /90%/);
  assert.deepEqual(info.included, ['Lenovo Yoga 7 16" laptop', "Original power cord"]);
  assert.match(info.notIncluded.join(" "), /no box/i);
  assert.match(spec("cpu"), /Ryzen 5 7535U/);
  assert.match(spec("cpu"), /4\.6 GHz/);
  assert.match(spec("storage"), /512 GB/);
  assert.match(spec("os"), /Windows 11 Home/);
});

test("facts after Specifications are retained and repeated statements are listed once", () => {
  const info = Inspection.sellerInfo(Text.fromText("Specifications:\nProcessor: Intel Core i5 4.6 GHz\nBattery is dead.\nScreen has cracks.\nScreen has cracks"));
  assert.match(info.battery.join(" "), /dead/);
  assert.deepEqual(info.condition, ["Screen has cracks."]);
  const condition = Inspection.sellerInfo(Text.fromText("Condition: Used, works great. Small scratch on lid.\nBattery: 85% health"));
  assert.deepEqual(condition.condition, ["Used, works great.", "Small scratch on lid."]);
  assert.deepEqual(condition.battery, ["Battery: 85% health"]);
});

test("policies and advertising do not become facts", () => {
  const info = Inspection.sellerInfo(Text.fromText("Used laptop, tested.\n\nReturn policy:\nItems damaged during shipping must be reported.\nBattery is not covered by warranty."));
  assert.deepEqual(info.condition, ["Used laptop, tested."]);
  assert.deepEqual(info.battery, []);
});

test("a mention of the battery is judged, not just found", () => {
  assert.deepEqual([check("Battery report shows 90%.", "battery").status, check("Battery report shows 90%.", "battery").value], ["good", "90%"]);
  assert.equal(check("Battery health 72%", "battery").status, "warn");
  assert.equal(check("Battery is at 35% of its original capacity", "battery").status, "bad");
  assert.equal(check("The battery does not take or hold a charge.", "battery").status, "bad");
  assert.equal(check("Battery doesn't hold a charge", "battery").status, "bad");
  assert.deepEqual([check("No battery installed", "battery").status, check("No battery installed", "battery").value], ["bad", "немає"]);
  assert.equal(check("Battery holds a charge, cycle count 298", "battery").value, "298 циклів");
  assert.equal(check("Battery Health: 85%\nCycle Count: 633", "battery").value, "85%, 633 циклів");
  assert.equal(check("Battery: at least 80% health", "battery").value, "від 80%");
  assert.equal(check("No known battery issues, battery works great", "battery").status, "good");
  assert.equal(check("BIOS battery working fine", "battery").status, "unknown");
  // The state of charge and unrelated percentages are not battery health.
  assert.equal(check("Battery health is moderate (95% charge shown)", "battery").status, "warn");
  assert.equal(check("Battery 100% functional", "battery").value, "працює");
});

test("battery health is calculated from the capacities of a battery report", () => {
  const result = check("Design Capacity: 57,000 mWh\nFull Charge Capacity: 45,600 mWh", "battery");
  assert.deepEqual([result.status, result.value], ["good", "80%"]);
});

test("a missing charger is never shown as included", () => {
  for (const text of ["Charger not included", "Does NOT include a charger.", "No power cord or charger", "CHARGER: Not included", "AC Adapter Included: No", "Sold without an AC power adapter", "Requires USB-C power adapter - NOT included!"]) {
    assert.equal(check(text, "charger").status, "bad", text);
  }
  for (const text of ["Original charger included.", "Comes with the original 65W power adapter", "Charger Included: Yes", "What's included:\nLaptop\nPower cord"]) {
    assert.equal(check(text, "charger").status, "good", text);
  }
  assert.equal(check("Comes with the original 65W power adapter", "charger").value, "65 W");
  assert.equal(check("What's not included:\nCharger, box", "charger").status, "bad");
  assert.equal(check("", "charger", "Dell Latitude 5420 16GB No AC").status, "bad");
  assert.equal(check("Charger included", "charger", "Dell Latitude No charger").status, "warn");
  assert.equal(check("The laptop is fast.", "charger").status, "unknown");
});

test("locks are told apart from their absence", () => {
  assert.equal(check("BIOS password: No\nMDM enabled: No\nComputrace: No", "locks").status, "good");
  assert.equal(check("No BIOS password, no MDM or activation lock", "locks").status, "good");
  assert.equal(check("BIOS is password locked", "locks").status, "bad");
  assert.equal(check("BIOS locked, not able to enter setup", "locks").status, "bad");
  assert.equal(check("Laptop is MDM locked", "locks").status, "bad");
  const partial = check("No BIOS password", "locks");
  assert.equal(partial.status, "partial");
  assert.match(partial.question, /MDM/);
});

test("negations and subjects are followed through a sentence", () => {
  assert.equal(check("The display shows no cracks or dead pixels.", "screen").status, "good");
  assert.equal(check("No scratches, dents, or cracks on the screen", "screen").status, "good");
  assert.equal(check("Screen has a crack in the corner", "screen").status, "bad");
  assert.equal(check("Screen has light scratches", "screen").status, "warn");
  assert.equal(check("Keyboard, trackpad and ports all work", "input").status, "good");
  assert.equal(check("Left Alt key does not work.", "input").status, "bad");
  const mixed = inspectText("Screen is perfect, but the keyboard has broken keys");
  assert.equal(mixed.checks.find(item => item.key === "screen").status, "good");
  assert.equal(mixed.checks.find(item => item.key === "input").status, "bad");
  assert.equal(check("No charger and the screen has cracks", "screen").status, "bad");
});

test("advertising does not count as a tested part", () => {
  assert.equal(check("The 14-inch display offers stunning visuals with excellent graphics.", "screen").status, "unknown");
  assert.equal(check("Display Features: Anti-glare, Flicker-Free", "screen").status, "unknown");
  assert.equal(check("Features a backlit keyboard, HDMI and USB ports", "input").status, "unknown");
});

test("warnings quote the seller and point to the block", () => {
  const { attention } = inspectText("Dell Latitude\nSold for parts or not working.\nWater damage, does not power on.\nCamera lens is cracked.\nAll sales are final.");
  const keys = attention.map(item => item.key);
  for (const key of ["parts", "liquid", "power", "camera", "returns"]) assert.ok(keys.includes(key), key);
  const parts = attention.find(item => item.key === "parts");
  assert.equal(parts.evidence.quote, "Sold for parts or not working.");
  assert.equal(parts.evidence.block, 1);
  assert.equal(attention[0].status, "bad");
});

test("hypothetical damage, warranties and grading legends raise no warnings", () => {
  assert.deepEqual(inspectText("If there is any issue or damage, contact us.\nWarranty does not cover water damage.").attention, []);
  const legend = [
    "Excellent - Device shows minor wear which may include minor frame wear and some scratching.",
    "Good - Device will include some scuffing to the body as well as a few scratches on the screen.",
    "Fair - Device will have wear that is visible, the screen will have deep scratches.",
    "Device has screen burns clearly visible on the display.",
    "Cracked Screen - The screen on the device will be cracked, this does not affect functionality."
  ].join("\n");
  assert.deepEqual(inspectText(legend).attention, []);
});

test("German, French and Italian listings are understood", () => {
  assert.equal(check("Ohne Netzteil", "charger").status, "bad");
  assert.equal(check("Ladegerät: Im Lieferumfang enthalten", "charger").status, "good");
  assert.equal(check("Laptop ist mit unbekanntem BIOS Passwort gesperrt", "locks").status, "bad");
  assert.equal(check("Akku defekt", "battery").status, "bad");
  assert.equal(check("Akkuzustand 88 %", "battery").value, "88%");
  assert.equal(check("Sans chargeur", "charger").status, "bad");
  assert.equal(check("Clavier non fonctionnel.", "input").status, "bad");
  assert.equal(check("schermo ok e touch funziona", "screen").status, "good");
  assert.ok(inspectText("Wird als defekt/Ersatzteil verkauft").attention.some(item => item.key === "parts"));
});

test("hardware is recognised in typical wording", () => {
  const facts = Inspection.facts;
  assert.equal(facts("Intel Core i7-1185G7 3.00GHz").cpu, "i7-1185G7");
  assert.equal(facts("Core Ultra 5 120U").cpu, "Ultra 5 120U");
  assert.equal(facts("AMD Ryzen 7 PRO 4750U").cpu, "Ryzen 7 4750U");
  assert.equal(facts("Ryzen AI 9 HX 370").cpu, "Ryzen AI 9 HX 370");
  assert.equal(facts("Lenovo M.2 SSD slot").cpu, undefined);
  assert.equal(facts("Installed RAM: 32.0 GB (31.7 GB usable)\nStorage: 557 GB of 954 GB used").ram, "32 GB");
  assert.equal(facts("Storage: 557 GB of 954 GB used").storage, "954 GB");
  assert.equal(facts("128GB SSD (Kingston) + 1TB HDD").storage, "128 GB + 1 TB");
  assert.equal(facts("ssd: 256 GB\nhdd: No HDD").storage, "256 GB");
  assert.equal(facts("16GB RAM No SSD No OS").storage, "Відсутній");
  assert.equal(facts("Maximum Supported Memory: 96 GB\nMemory: 16 GB").ram, "16 GB");
  assert.equal(facts("8GB RAM, supports up to 64GB RAM").ram, "8 GB");
  assert.equal(facts("GeForce RTX 5060 8GB GDDR7, 16GB DDR5").ram, "16 GB");
  assert.equal(facts('15.6" Full HD').screen, "15.6″");
});

test("equal hardware written differently is not a contradiction", () => {
  const conflicts = (first, second) => Inspection.inspect([
    { kind: "title", label: "a", text: first }, { kind: "description", label: "b", text: second }
  ]).conflicts.map(item => item.key);
  assert.deepEqual(conflicts("i7-8565U 1TB SSD", "Core i7 8565 954 GB SSD"), []);
  assert.deepEqual(conflicts("512GB SSD", "512GB SSD + 1TB HDD"), []);
  assert.deepEqual(conflicts("16GB RAM 256GB SSD", "8GB RAM 512GB SSD"), ["ram", "storage"]);
  const variation = Inspection.inspect([{ kind: "title", label: "a", text: "16GB RAM" }, { kind: "description", label: "b", text: "8GB RAM" }], { variations: true });
  assert.deepEqual(variation.conflicts, []);
});
