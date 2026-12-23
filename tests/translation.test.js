"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sources = ["description-text.js", "translation.js"].map(name => fs.readFileSync(path.join(__dirname, "..", name), "utf8"));

function load(Translator) {
  const sandbox = { console, Translator, globalThis: null };
  sandbox.globalThis = sandbox;
  for (const source of sources) vm.runInNewContext(source, sandbox);
  return { Translation: sandbox.EbayLaptopTranslation, Text: sandbox.EbayLaptopDescriptionText };
}

// Behaves like Chrome's model at its worst: every line break and tab is lost.
function fakeApi(calls = [], translate = text => `укр(${text.replace(/\s+/g, " ")})`) {
  return {
    availability: async () => "available",
    create: async pair => ({ async translate(text) { calls.push({ text, language: pair.sourceLanguage }); return translate(text, pair); } })
  };
}

test("creates and reuses one Chrome translator per language", async () => {
  const availabilityCalls = [];
  const createCalls = [];
  const downloadProgress = [];
  const fakeTranslator = { translate: async text => `uk:${text}` };
  const { Translation } = load({
    async availability(options) { availabilityCalls.push(options); return "downloadable"; },
    async create(options) {
      createCalls.push(options);
      options.monitor({
        addEventListener(type, callback) {
          assert.equal(type, "downloadprogress");
          callback({ loaded: 0.4 });
          callback({ loaded: 1 });
        }
      });
      return fakeTranslator;
    }
  });
  const [first, second] = await Promise.all([
    Translation.getTranslator("en", loaded => downloadProgress.push(loaded)),
    Translation.getTranslator("en")
  ]);
  assert.equal(first, fakeTranslator);
  assert.equal(second, fakeTranslator);
  assert.equal(createCalls.length, 1);
  assert.equal(availabilityCalls[0].sourceLanguage, "en");
  assert.equal(availabilityCalls[0].targetLanguage, "uk");
  assert.deepEqual(downloadProgress, [0.4, 1]);
  await Translation.getTranslator("de");
  assert.equal(createCalls.length, 2);
});

test("a translated description keeps its headings, lists, tables and indentation", async () => {
  const { Translation, Text } = load(fakeApi());
  const blocks = Text.fromText("Condition notes:\n\n• Small scratch on the lid\n• Keyboard works fine\n\nBattery condition:\tholds a good charge\nThe laptop was tested by our team.\n      It boots without any problems.");
  const { translate } = await Translation.translateTexts(blocks.flatMap(block => [block.k, block.x]).filter(Boolean));
  assert.equal(Text.toText(blocks, translate), [
    "укр(Condition notes)",
    "",
    "• укр(Small scratch on the lid)",
    "• укр(Keyboard works fine)",
    "",
    "укр(Battery condition): укр(holds a good charge)",
    "укр(The laptop was tested by our team.)",
    "        укр(It boots without any problems.)"
  ].join("\n"));
});

test("sentences are translated once and separators inside a value stay", async () => {
  const calls = [];
  const { Translation } = load(fakeApi(calls));
  const progress = [];
  const { translate, total } = await Translation.translateTexts(
    ["Works well. Tested daily.", "Works well.", "Works well. | Ships fast"],
    { onProgress: value => progress.push(value) }
  );
  assert.equal(total, 3);
  assert.equal(calls.length, 3);
  assert.equal(translate("Works well. | Ships fast"), "укр(Works well.) | укр(Ships fast)");
  assert.equal(progress[0].completed, 0);
  assert.equal(progress.at(-1).completed, 3);
  // A second description with the same sentence needs no new call.
  await Translation.translateTexts(["Works well."]);
  assert.equal(calls.length, 3);
});

test("model names, units and common labels never reach the translator", async () => {
  const calls = [];
  const { Translation } = load(fakeApi(calls));
  const values = ["Dell Latitude 5420", "Intel Core i5-1145G7", "16 GB DDR4 RAM", "512GB NVMe SSD", "Wi-Fi 6 / Bluetooth 5.2", "Windows 11 Pro", "Processor", "Not Included", "Yes"];
  const { translate } = await Translation.translateTexts(values);
  assert.deepEqual(calls, []);
  assert.equal(translate("Dell Latitude 5420"), "Dell Latitude 5420");
  assert.equal(translate("Processor"), "Процесор");
  assert.equal(translate("Not Included"), "Не входить");
});

test("the language of the description selects the translator", async () => {
  const calls = [];
  const { Translation } = load(fakeApi(calls));
  assert.equal(Translation.detectLanguage("Der Akku ist gut und das Display hat keine Kratzer"), "de");
  assert.equal(Translation.detectLanguage("La batterie est en bon état, vendu sans chargeur pour cette raison"), "fr");
  assert.equal(Translation.detectLanguage("The battery is good and the screen has no scratches"), "en");
  assert.equal(Translation.detectLanguage("Ноутбук у доброму стані, батарея тримає"), "uk");
  assert.equal(Translation.detectLanguage("i5 16GB 512GB"), "");
  await Translation.translateTexts(["Das Notebook ist gebraucht und wird ohne Netzteil verkauft.", "Sehr gepflegt."]);
  assert.deepEqual(calls.map(call => call.language), ["de", "de"]);
});

test("capital letters are calmed before translation, abbreviations are not", async () => {
  const calls = [];
  const { Translation } = load(fakeApi(calls));
  await Translation.translateTexts(["NO CHARGER INCLUDED WITH THIS HP LAPTOP", "BIOS is locked"]);
  assert.deepEqual(calls.map(call => call.text), ["No charger included with this HP laptop", "BIOS is locked"]);
});

test("very long sentences are split between words", async () => {
  const calls = [];
  const { Translation } = load(fakeApi(calls, text => text));
  const sentence = `The laptop ${"works really well every single day, ".repeat(80)}and ships fast`;
  const { translate } = await Translation.translateTexts([sentence]);
  assert.ok(calls.length > 1);
  assert.ok(calls.every(call => call.text.length <= 900));
  assert.equal(translate(sentence), sentence);
});

test("one failed sentence stays original, a missing translator is reported", async () => {
  const { Translation } = load(fakeApi([], text => { if (/scratch/.test(text)) throw new Error("model error"); return "ок"; }));
  const result = await Translation.translateTexts(["Small scratch on lid", "Keyboard works fine"]);
  assert.equal(result.failed, 1);
  assert.equal(result.translate("Small scratch on lid"), "Small scratch on lid");
  assert.equal(result.translate("Keyboard works fine"), "ок");

  await assert.rejects(load(undefined).Translation.translateTexts(["Keyboard works fine"]), error => error.code === "api-unavailable");
  const unavailable = load({ availability: async () => "unavailable", create: async () => ({}) }).Translation;
  await assert.rejects(unavailable.translateTexts(["Keyboard works fine"]), error => error.code === "language-pair-unavailable");
  assert.equal(await unavailable.isReady("en"), false);
});

test("a cancelled translation stops asking the translator", async () => {
  const calls = [];
  const { Translation } = load(fakeApi(calls));
  const texts = Array.from({ length: 50 }, (_, index) => `Sentence number ${index} is here`);
  const result = await Translation.translateTexts(texts, { isCancelled: () => calls.length >= 5 });
  assert.equal(result.cancelled, true);
  assert.ok(calls.length < 12);
});
