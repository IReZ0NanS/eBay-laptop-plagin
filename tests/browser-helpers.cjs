// Shared setup for the Playwright browser checks.
const fs = require('node:fs');
const path = require('node:path');

// Content scripts of eBay pages in the order Chrome injects them: page start first, then the rest.
function contentScripts(root) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  return manifest.content_scripts.filter(entry => entry.matches.some(match => match.includes('.ebay.com/'))).flatMap(entry => entry.js);
}

function launchOptions() {
  return { headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}) };
}

module.exports = { contentScripts, launchOptions };
