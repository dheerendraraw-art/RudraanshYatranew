/**
 * Synchronize structured Offer pricing & microdata tokens across package HTML pages
 * directly from data/treks.json, then run canonical drift verification.
 *
 * Run with: npm run sync-treks
 */

const fs = require('fs');
const path = require('path');
const { verifyTreksSync } = require('./verify-treks-sync');

const ROOT_DIR = path.resolve(__dirname, '..');
const TREKS_PATH = path.join(ROOT_DIR, 'data', 'treks.json');

const catalog = JSON.parse(fs.readFileSync(TREKS_PATH, 'utf8'));
const pkgs = catalog.packages || {};

const PAGE_OFFER_SYNC = [
    {
        file: 'khaliya-top.html',
        pkgId: 'khaliya-top',
        variant: 'pithoragarh',
        maxVariant: 'delhi_ncr'
    },
    {
        file: 'panchachuli.html',
        pkgId: 'panchachuli-base-camp',
        variant: 'pithoragarh'
    },
    {
        file: 'darma-valley.html',
        pkgId: 'darma-valley',
        variant: 'delhi_dehradun'
    },
    {
        file: 'adi-kailash-from-pithoragarh.html',
        pkgId: 'adi-kailash-pithoragarh',
        variant: 'pithoragarh'
    },
    {
        file: 'adi-kailash-from-kathgodam.html',
        pkgId: 'adi-kailash-kathgodam',
        variant: 'kathgodam'
    },
    {
        file: 'adi-kailash-from-delhi.html',
        pkgId: 'adi-kailash-delhi',
        variant: 'delhi_ncr'
    },
    {
        file: 'adi-kailash-patal-bhuvaneshwar.html',
        pkgId: 'adi-kailash-patal-bhuvaneshwar',
        variant: 'pithoragarh',
        maxVariant: 'delhi_ncr'
    }
];

function fmtInr(num) {
    return Number(num).toLocaleString('en-IN');
}

let updatedCount = 0;

for (const cfg of PAGE_OFFER_SYNC) {
    const pkg = pkgs[cfg.pkgId];
    if (!pkg || !pkg.pricesByStartPoint || !pkg.pricesByStartPoint[cfg.variant]) continue;

    const priceNum = String(pkg.pricesByStartPoint[cfg.variant].priceInr);
    const maxNum = cfg.maxVariant && pkg.pricesByStartPoint[cfg.maxVariant]
        ? pkg.pricesByStartPoint[cfg.maxVariant].priceInr
        : null;

    const filePath = path.join(ROOT_DIR, cfg.file);
    if (!fs.existsSync(filePath)) continue;

    const original = fs.readFileSync(filePath, 'utf8');
    let next = original;

    // Sync schema.org Offer microdata <meta itemprop="price" content="..." />
    next = next.replace(
        /(<meta\s+itemprop="priceCurrency"\s+content="INR"\s*\/?>\s*<meta\s+itemprop="price"\s+content=")(\d+)("\s*\/?>)/gi,
        `$1${priceNum}$3`
    );

    // Sync priceRange in JSON-LD when maxVariant is specified
    if (maxNum) {
        const expectedRange = `₹${fmtInr(priceNum)} - ₹${fmtInr(maxNum)}`;
        next = next.replace(/"priceRange"\s*:\s*"[^"]+"/g, `"priceRange": "${expectedRange}"`);
    }

    if (next !== original) {
        fs.writeFileSync(filePath, next, 'utf8');
        updatedCount++;
        console.log(`Synced structured offers in ${cfg.file} from data/treks.json`);
    }
}

console.log(`sync-treks complete (${updatedCount} file(s) updated). Running verification...`);
const errs = verifyTreksSync();
process.exit(errs === 0 ? 0 : 1);
