/**
 * Automated SEO & Metadata Verification Guard
 * Run standalone: npm run verify-metadata
 * Automatically invoked by: npm test (scripts/verify-assets.js)
 */

const fs = require('fs');
const path = require('path');
const { getPublicHtmlFiles, computeLatestContentTimestamp } = require('../lib/metadata-sync');

const ROOT_DIR = path.resolve(__dirname, '..');
const EXPECTED_KHALIYA_TITLE = 'Khaliya Top Trek Guide, Munsiyari | Rudraansh Yatra';

function extractAttr(tag, attrName) {
    if (!tag) return '';
    const m = tag.match(new RegExp(`\\b${attrName}=(["'])([\\s\\S]*?)\\1`, 'i'));
    return m ? m[2].trim() : '';
}

function verifyMetadata(reporter) {
    let localErrors = 0;
    const pass = (msg) => (reporter && reporter.pass ? reporter.pass(msg) : console.log(`\x1b[32m✔ PASS:\x1b[0m ${msg}`));
    const fail = (msg) => {
        localErrors++;
        if (reporter && reporter.fail) reporter.fail(msg);
        else console.error(`\x1b[31m✖ FAIL:\x1b[0m ${msg}`);
    };

    const files = getPublicHtmlFiles(ROOT_DIR);
    const titlesSeen = new Map();
    const descsSeen = new Map();

    for (const rel of files) {
        const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');

        // 1. No deprecated meta keywords anywhere
        if (/<meta\b[^>]*\bname=(["'])keywords\1/i.test(html)) {
            fail(`${rel} still contains <meta name="keywords">`);
        }

        // 1b. No <style> block may swallow <meta>, <script>, or <link> tags
        for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
            if (/<(?:meta|script|link)\b/i.test(m[1])) {
                fail(`${rel} has unclosed or broken <style> block containing HTML tags`);
            }
        }

        // 2. Exactly one <h1> per page
        const h1Count = (html.match(/<h1\b/gi) || []).length;
        if (h1Count !== 1) {
            fail(`${rel} has ${h1Count} <h1> elements (expected exactly 1)`);
        }

        // Skip template placeholder comparisons for blog.html beyond checking placeholders exist consistently
        if (rel === 'blog.html') {
            if (!html.includes('<title>{{META_TITLE}}</title>') ||
                !html.includes('property="og:title" content="{{OG_TITLE}}"') ||
                !html.includes('name="twitter:title" content="{{OG_TITLE}}"')) {
                fail('blog.html template title/og:title/twitter:title placeholders are inconsistent');
            }
            continue;
        }

        // 3. Unique non-empty <title> & unique non-empty <meta name="description">
        const title = ((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim();
        const descTag = (html.match(/<meta\b[^>]*\bname=(["'])description\1[^>]*>/i) || [])[0] || '';
        const desc = extractAttr(descTag, 'content');

        if (!title) fail(`${rel} has empty or missing <title>`);
        if (!desc) fail(`${rel} has empty or missing <meta name="description">`);

        if (title) {
            if (titlesSeen.has(title)) {
                fail(`Duplicate <title> across "${titlesSeen.get(title)}" and "${rel}": "${title}"`);
            } else {
                titlesSeen.set(title, rel);
            }
        }
        if (desc) {
            if (descsSeen.has(desc)) {
                fail(`Duplicate meta description across "${descsSeen.get(desc)}" and "${rel}"`);
            } else {
                descsSeen.set(desc, rel);
            }
        }

        // 4. <title> == og:title == twitter:title + guard against broken extra attributes
        const ogTag = (html.match(/<meta\b[^>]*\bproperty=(["'])og:title\1[^>]*>/i) || [])[0] || '';
        const twTag = (html.match(/<meta\b[^>]*\bname=(["'])twitter:title\1[^>]*>/i) || [])[0] || '';
        const ogTitle = extractAttr(ogTag, 'content');
        const twTitle = extractAttr(twTag, 'content');

        if (!ogTag || !twTag) {
            fail(`${rel} missing og:title or twitter:title meta tag`);
        } else {
            if (ogTitle !== title) fail(`${rel} og:title ("${ogTitle}") !== <title> ("${title}")`);
            if (twTitle !== title) fail(`${rel} twitter:title ("${twTitle}") !== <title> ("${title}")`);
            if (/"s\s+Included/i.test(ogTag) || /"s\s+Included/i.test(twTag)) {
                fail(`${rel} has malformed extra quote inside social title tag`);
            }
        }

        // 5. Consistent 2027 footer copyright on every public page
        if (/&copy;\s*2026\b/i.test(html) || /©\s*2026\b/.test(html)) {
            fail(`${rel} still has outdated 2026 footer copyright`);
        }
    }

    // 6. Specific /khaliya-top title constraint (<60 chars & accurate heights)
    const ktHtml = fs.readFileSync(path.join(ROOT_DIR, 'khaliya-top.html'), 'utf8');
    const ktTitle = ((ktHtml.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '').trim();
    if (ktTitle !== EXPECTED_KHALIYA_TITLE || ktTitle.length >= 60) {
        fail(`khaliya-top.html title "${ktTitle}" (${ktTitle.length} chars) must equal "${EXPECTED_KHALIYA_TITLE}" (<60 chars)`);
    }

    // 7. Evergreen guides year consistency check
    const evergreenGuides = [
        'blog/adi-kailash-vs-kailash-mansarovar-real-difference.html',
        'blog/adi-kailash-yatra-complete-guide-2026.html',
        'blog/inner-line-permit-adi-kailash-2026-step-by-step.html',
        'blog/om-parvat-darshan-complete-guide-2026.html',
        'blog/adi-kailash-yatra-cost-package-price-breakdown-budget-guide.html',
        'blog/best-time-to-visit-adi-kailash-om-parvat-weather-season-guide.html',
        'blog/how-to-reach-adi-kailash-from-delhi-kathgodam-pithoragarh-route-map.html'
    ];
    const staleGuidePatterns = [
        'Cost Comparison 2026',
        'Cost (2026)',
        'Adi Kailash 2026',
        'Kailash Mansarovar 2026</th>',
        'Guide 2026',
        '2026 Adi Kailash',
        'Yatra in 2026',
        'ILP Fees for Adi Kailash 2026',
        'as of 2026',
        'Pithoragarh (2026)',
        'Status (2026)',
        '2026 Season',
        'Packages 2026',
        'Adi Kailash Yatra 2026'
    ];
    for (const rel of evergreenGuides) {
        const lines = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
            if (/Welcomed at Tanakpur|ilp-date-revised|permits-open|datePublished|Published:/i.test(line)) return;
            for (const pat of staleGuidePatterns) {
                if (line.includes(pat)) {
                    fail(`${rel}:${idx + 1} contains stale guide year phrase "${pat}"`);
                }
            }
        });
    }

    // 8. Homepage article:modified_time & JSON-LD dateModified >= real latest content date
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    const expectedLatest = computeLatestContentTimestamp(ROOT_DIR);
    const modMeta = (indexHtml.match(/<meta\b[^>]*\bproperty=["']article:modified_time["'][^>]*\bcontent=["']([^"']+)["']/i) || [])[1] || '';
    const modLd = (indexHtml.match(/"@type"\s*:\s*"WebPage"[\s\S]*?"dateModified"\s*:\s*"([^"]+)"/) || [])[1] || '';
    const modMetaMs = Date.parse(modMeta);
    const modLdMs = Date.parse(modLd);

    if (!Number.isFinite(modMetaMs) || modMetaMs < expectedLatest.ms) {
        fail(`index.html article:modified_time ("${modMeta}") is older than latest content ("${expectedLatest.iso}" from ${expectedLatest.source})`);
    }
    if (!Number.isFinite(modLdMs) || modLdMs < expectedLatest.ms) {
        fail(`index.html WebPage dateModified ("${modLd}") is older than latest content ("${expectedLatest.iso}")`);
    }

    // 9. server.js dynamic homepage modified_time hook
    const srvRaw = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
    if (!srvRaw.includes('computeLatestContentTimestamp')) {
        fail('server.js must use computeLatestContentTimestamp for live homepage modified_time');
    }

    if (localErrors === 0) {
        pass(`All ${files.length} public pages verified: 0 meta keywords, unique titles/descriptions, matching social titles, single H1, 2027 policy, auto modified_time (${expectedLatest.iso})`);
    }
    return localErrors;
}

module.exports = { verifyMetadata };

if (require.main === module) {
    console.log('\n--- Verifying Metadata & SEO Consistency ---');
    const errs = verifyMetadata();
    console.log('\n----------------------------------------');
    if (errs === 0) {
        console.log('\x1b[32m✔ ALL METADATA CHECKS PASSED!\x1b[0m\n');
        process.exit(0);
    } else {
        console.error(`\x1b[31m✖ FOUND ${errs} METADATA ISSUE(S)!\x1b[0m\n`);
        process.exit(1);
    }
}
