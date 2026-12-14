/**
 * Single Source of Truth Drift Verification against data/treks.json
 * Run standalone: npm run verify-treks
 * Automatically invoked by: npm test (scripts/verify-assets.js)
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const TREKS_PATH = path.join(ROOT_DIR, 'data', 'treks.json');

function fmtInr(num) {
    return Number(num).toLocaleString('en-IN');
}

function fmtNum(num) {
    return Number(num).toLocaleString('en-US');
}

function normalizeText(html) {
    return String(html || '')
        .replace(/&#8377;/g, '₹')
        .replace(/&rsquo;/g, "'")
        .replace(/&ndash;/g, '–')
        .replace(/&mdash;/g, '—')
        .replace(/&amp;/g, '&')
        .replace(/&middot;/g, '·')
        .replace(/&bull;/g, '•');
}

function hasPrice(normalizedHtml, num) {
    const f = fmtInr(num);
    return normalizedHtml.includes(`₹${f}`) || normalizedHtml.includes(`Rs.${f}`) || normalizedHtml.includes(`Rs. ${f}`);
}

function extractMeta(html) {
    const desc = (html.match(/<meta\b[^>]*\bname=["']description["'][\s\S]*?\bcontent=["']([^"']*)["']/i) || [])[1] || '';
    const ogDesc = (html.match(/<meta\b[^>]*\bproperty=["']og:description["'][\s\S]*?\bcontent=["']([^"']*)["']/i) || [])[1] || '';
    const twDesc = (html.match(/<meta\b[^>]*\bname=["']twitter:description["'][\s\S]*?\bcontent=["']([^"']*)["']/i) || [])[1] || '';
    return {
        description: normalizeText(desc),
        ogDescription: normalizeText(ogDesc),
        twitterDescription: normalizeText(twDesc)
    };
}

function extractJsonLdBlocks(html) {
    const blocks = [];
    for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
        try {
            blocks.push(JSON.parse(m[1]));
        } catch (err) {
            // JSON validity itself is checked in section 2 of verify-assets.js
        }
    }
    return blocks;
}

function verifyTreksSync(reporter) {
    let localErrors = 0;
    const pass = (msg) => (reporter && reporter.pass ? reporter.pass(msg) : console.log(`\x1b[32m✔ PASS:\x1b[0m ${msg}`));
    const fail = (msg) => {
        localErrors++;
        if (reporter && reporter.fail) reporter.fail(msg);
        else console.error(`\x1b[31m✖ FAIL:\x1b[0m ${msg}`);
    };

    const assert = (cond, okMsg, errMsg) => {
        if (cond) {
            if (okMsg) pass(okMsg);
        } else {
            fail(errMsg);
        }
    };

    if (!fs.existsSync(TREKS_PATH)) {
        fail('data/treks.json is missing!');
        return localErrors;
    }

    let treksData;
    try {
        treksData = JSON.parse(fs.readFileSync(TREKS_PATH, 'utf8'));
    } catch (e) {
        fail(`data/treks.json invalid JSON: ${e.message}`);
        return localErrors;
    }

    const pkgs = treksData.packages || {};
    const policies = treksData.refundPolicies || {};
    const requiredIds = [
        'khaliya-top',
        'panchachuli-base-camp',
        'darma-valley',
        'adi-kailash-pithoragarh',
        'adi-kailash-kathgodam',
        'adi-kailash-delhi',
        'adi-kailash-patal-bhuvaneshwar',
        'patal-bhuvaneshwar'
    ];

    for (const id of requiredIds) {
        const pkg = pkgs[id];
        if (!pkg) {
            fail(`data/treks.json missing required package "${id}"`);
            continue;
        }
        if (pkg.status !== 'verified') {
            fail(`data/treks.json package "${id}" status is "${pkg.status}", expected "verified"`);
        }
        if (JSON.stringify(pkg).includes('conflictNotes') || JSON.stringify(pkg).includes('conflictNote')) {
            fail(`data/treks.json package "${id}" still contains unresolved conflictNotes`);
        }
        if (!pkg.refundPolicyId || !policies[pkg.refundPolicyId]) {
            fail(`data/treks.json package "${id}" has missing/unknown refundPolicyId "${pkg.refundPolicyId}"`);
        }
    }
    if (localErrors === 0) {
        pass(`data/treks.json validated (${requiredIds.length} verified packages, refund policies linked)`);
    }

    const readPage = (rel) => {
        const raw = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
        return {
            raw,
            norm: normalizeText(raw),
            meta: extractMeta(raw),
            ld: extractJsonLdBlocks(raw)
        };
    };

    // 1. Khaliya Top (khaliya-top.html)
    const kt = pkgs['khaliya-top'];
    if (kt) {
        const beforeKt = localErrors;
        const page = readPage('khaliya-top.html');
        const ldStr = JSON.stringify(page.ld);
        const ktAlt = kt.altitudes;
        const ktDist = kt.distances;
        const ktGain = kt.elevationGain;
        const ktP = kt.pricesByStartPoint;

        // Meta tags match treks.json
        for (const [tag, val] of Object.entries(page.meta)) {
            assert(
                val.includes(`${fmtNum(ktAlt.munsiyariTownMeters)}m`) &&
                val.includes(`${fmtNum(ktAlt.khaliyaTopRidgeMeters)}m`) &&
                val.includes(`${fmtNum(ktAlt.zeroPointSummitMeters)}m`) &&
                val.includes(`${ktDist.totalMunsiyariToZeroPointKm} km`) &&
                val.includes(`${ktDist.oneWayTrekTotalKm} km`) &&
                val.includes(`${ktDist.roundTripTrekKm} km`) &&
                val.includes(`${ktDist.campsiteToZeroPointKm} km`),
                null,
                `khaliya-top.html ${tag} drifted from data/treks.json`
            );
        }

        // JSON-LD TouristTrip Offer price + priceRange + peaks
        assert(
            ldStr.includes(`"price":"${ktP.pithoragarh.priceInr}"`) &&
            ldStr.includes(`₹${fmtInr(ktP.pithoragarh.priceInr)} - ₹${fmtInr(ktP.delhi_ncr.priceInr)}`),
            null,
            'khaliya-top.html JSON-LD Offer price/priceRange drifted from data/treks.json'
        );

        // Required prices in HTML/FAQ/Schema
        for (const variant of Object.keys(ktP)) {
            assert(
                hasPrice(page.norm, ktP[variant].priceInr),
                null,
                `khaliya-top.html missing canonical ${variant} price ₹${fmtInr(ktP[variant].priceInr)}`
            );
        }

        // Altitudes & Elevation Gains
        for (const m of [
            ktAlt.munsiyariTownMeters,
            ktAlt.balatiBendMeters,
            ktAlt.kmvnCampsiteMeters,
            ktAlt.khaliyaTopRidgeMeters,
            ktAlt.zeroPointSummitMeters
        ]) {
            assert(
                page.norm.includes(fmtNum(m)),
                null,
                `khaliya-top.html missing canonical altitude ${fmtNum(m)}m`
            );
        }
        for (const g of [ktGain.balatiToKhaliyaRidgeMeters, ktGain.balatiToZeroPointMeters, ktGain.campsiteToZeroPointMeters]) {
            assert(
                page.norm.includes(`+${fmtNum(g)}`),
                null,
                `khaliya-top.html missing canonical elevation gain +${fmtNum(g)}m`
            );
        }

        // All visible peak elevations from data/treks.json
        for (const [peakName, peakM] of Object.entries(ktAlt.peaksVisible || {})) {
            assert(
                page.norm.includes(fmtNum(peakM)),
                null,
                `khaliya-top.html missing canonical elevation ${fmtNum(peakM)}m for ${peakName}`
            );
        }

        // Key distances in body, tables & FAQs
        for (const d of [
            `${ktDist.munsiyariToBalatiDriveKm.toFixed(1)} km`,
            `${ktDist.balatiToKmvnCampsiteKm} km`,
            `${ktDist.kmvnCampsiteToKhaliyaRidgeKm} km`,
            `${ktDist.ridgeToZeroPointKm} km`,
            `${ktDist.campsiteToZeroPointKm} km`,
            `${ktDist.oneWayRidgeTrekKm.toFixed(1)} km`,
            `${ktDist.oneWayTrekTotalKm} km`,
            `${ktDist.roundTripTrekKm} km`,
            `${ktDist.totalMunsiyariToZeroPointKm} km`
        ]) {
            assert(
                page.norm.includes(d) && (ldStr.includes(d) || ldStr.includes(d.replace('.0 ', ' '))),
                null,
                `khaliya-top.html or its JSON-LD missing canonical distance "${d}"`
            );
        }

        // Cross-link cards synced to Panchachuli & Patal Bhuvaneshwar canonical facts
        const pc = pkgs['panchachuli-base-camp'];
        const pb = pkgs['patal-bhuvaneshwar'];
        if (pc) {
            assert(
                hasPrice(page.norm, pc.pricesByStartPoint.pithoragarh.priceInr) &&
                page.norm.includes(`${fmtNum(pc.altitudes.baseCampMeters)}m`),
                null,
                'khaliya-top.html Panchachuli cross-link card drifted from data/treks.json'
            );
        }
        if (pb) {
            assert(
                page.norm.includes(`${pb.altitudes.caveVerticalDescentFeet} ft`) &&
                page.norm.includes(`${pb.distances.caveInteriorTunnelLengthMeters}m`),
                null,
                'khaliya-top.html Patal Bhuvaneshwar cross-link card drifted from data/treks.json'
            );
        }

        // Unique FAQ button IDs
        const faqIds = [...page.raw.matchAll(/class="faq-question"\s+id="(faq-[^"]+)"/g)].map((m) => m[1]);
        const uniqueFaqIds = new Set(faqIds);
        assert(
            faqIds.length === uniqueFaqIds.size,
            null,
            `khaliya-top.html contains duplicate FAQ button IDs (${faqIds.length} vs ${uniqueFaqIds.size})`
        );

        // Banned stale tokens
        const bannedKt = [
            '2,298m',
            '₹9,500 - ₹14,500',
            '160 ft descent',
            '₹16,500',
            '14.0 km one way to Zero Point',
            'Hardeol &amp; Trishuli <span class="peak-alt">7,151 m</span>',
            'Nanda Devi &amp; Nanda Kot <span class="peak-alt">7,816 m</span>',
            'Nanda Devi East &amp; West (7,816m)',
            'Nanda Devi East and West (7,816m)',
            'approx. 500m, 3,700m',
            'continue 500m along the ridge',
            'located 1 km beyond',
            'between 3,150m and 3,500m',
            '13.6 km to 14.0 km',
            '13.6 km to 14 km'
        ];
        for (const bad of bannedKt) {
            assert(!page.raw.includes(bad), null, `khaliya-top.html contains stale value "${bad}"`);
        }
        if (localErrors === beforeKt) {
            pass('khaliya-top.html verified against data/treks.json (meta, JSON-LD, FAQs, tables, cross-links)');
        }
    }

    // 2. Panchachuli Base Camp (panchachuli.html)
    const pc = pkgs['panchachuli-base-camp'];
    if (pc) {
        const beforePc = localErrors;
        const page = readPage('panchachuli.html');
        const ldStr = JSON.stringify(page.ld);
        const bcM = fmtNum(pc.altitudes.baseCampMeters);
        const bcFt = fmtNum(pc.altitudes.baseCampFeet);
        const pInr = pc.pricesByStartPoint.pithoragarh.priceInr;

        assert(
            page.norm.includes(`${bcM} meters (${bcFt} feet)`) &&
            page.meta.description.includes(`${bcM}m`) &&
            page.meta.ogDescription.includes(`${bcM}m`) &&
            page.meta.twitterDescription.includes(`${bcM}m`) &&
            ldStr.includes(`${bcM}m`) &&
            hasPrice(page.norm, pInr) &&
            hasPrice(page.meta.description, pInr) &&
            ldStr.includes(`"price":"${pInr}"`) &&
            page.norm.includes(`${pc.distances.roadDriveOneWayKm} km one way`) &&
            page.norm.includes(`${pc.distances.roadDriveRoundTripKm} km round trip`) &&
            page.norm.includes(`${pc.distances.trekRoundTripKm} km`),
            null,
            'panchachuli.html drifted from data/treks.json'
        );

        for (const bad of ['4,260 meters', '4,260m', 'Pithoragarh to Dhar village round trip', 'Inquire / Book Trek</h3>']) {
            assert(!page.raw.includes(bad), null, `panchachuli.html contains stale value "${bad}"`);
        }
        if (localErrors === beforePc) {
            pass('panchachuli.html verified against data/treks.json');
        }
    }

    // 3. Darma Valley (darma-valley.html)
    const dv = pkgs['darma-valley'];
    if (dv) {
        const page = readPage('darma-valley.html');
        assert(
            /^<!DOCTYPE html>\s*<html[^>]*>\s*<head>\s*<meta charset="UTF-8">/i.test(page.raw) &&
            page.norm.includes(`${dv.altitudes.dharchulaMeters}m`) &&
            page.norm.includes(`${dv.distances.pithoragarhToDharchulaRoadKm} km`) &&
            hasPrice(page.norm, dv.pricesByStartPoint.pithoragarh.priceInr) &&
            hasPrice(page.norm, dv.pricesByStartPoint.delhi_dehradun.priceInr) &&
            page.norm.includes(dv.pricesByStartPoint.delhi_dehradun.label),
            null,
            'darma-valley.html drifted from data/treks.json'
        );
        pass('darma-valley.html verified against data/treks.json');
    }

    // 4. Adi Kailash Routes & Patal Bhuvaneshwar
    const akRoutes = [
        { file: 'adi-kailash-from-pithoragarh.html', id: 'adi-kailash-pithoragarh', variant: 'pithoragarh' },
        { file: 'adi-kailash-from-kathgodam.html', id: 'adi-kailash-kathgodam', variant: 'kathgodam', extraBanned: ['NKE', '2 nights hotel in Pithoragarh'], extraRequired: ['KGM', '3 nights hotel in Pithoragarh'] },
        { file: 'adi-kailash-from-delhi.html', id: 'adi-kailash-delhi', variant: 'delhi_ncr', extraBanned: ['2 nights hotel in Pithoragarh', '2 hotel nights in Pithoragarh', '**Delhi Package'], extraRequired: ['3 nights hotel in Pithoragarh', '3 hotel nights in Pithoragarh'] },
        { file: 'adi-kailash-patal-bhuvaneshwar.html', id: 'adi-kailash-patal-bhuvaneshwar', variant: 'pithoragarh' }
    ];
    for (const r of akRoutes) {
        const pkg = pkgs[r.id];
        if (!pkg) continue;
        const page = readPage(r.file);
        const pInfo = pkg.pricesByStartPoint[r.variant];
        assert(
            hasPrice(page.norm, pInfo.priceInr) &&
            page.norm.includes(pInfo.label),
            null,
            `${r.file} price or duration drifted from data/treks.json`
        );
        for (const req of r.extraRequired || []) {
            assert(page.norm.includes(req), null, `${r.file} missing required token "${req}"`);
        }
        for (const bad of r.extraBanned || []) {
            assert(!page.raw.includes(bad), null, `${r.file} contains stale value "${bad}"`);
        }
        pass(`${r.file} verified against data/treks.json`);
    }

    const pbPkg = pkgs['patal-bhuvaneshwar'];
    if (pbPkg) {
        const page = readPage('patal-bhuvaneshwar.html');
        assert(
            page.norm.includes(`${fmtNum(pbPkg.altitudes.surfaceElevationMeters)} m`) &&
            page.norm.includes(`${pbPkg.altitudes.caveVerticalDescentFeet} feet`) &&
            page.norm.includes(`${pbPkg.distances.caveInteriorTunnelLengthMeters} metres`) &&
            page.norm.includes(`${pbPkg.distances.fromGangolihatKm} km`) &&
            page.norm.includes(`${pbPkg.distances.fromPithoragarhKm} km`),
            null,
            'patal-bhuvaneshwar.html drifted from data/treks.json'
        );
        pass('patal-bhuvaneshwar.html verified against data/treks.json');
    }

    // 5. Homepage (index.html) pricing, durations & schema ItemList integrity
    const idxPage = readPage('index.html');
    const pkgListSchema = idxPage.ld.find((x) => x['@type'] === 'ItemList' && Array.isArray(x.itemListElement));
    if (pkgListSchema) {
        assert(
            pkgListSchema.numberOfItems === pkgListSchema.itemListElement.length,
            null,
            `index.html package ItemList numberOfItems (${pkgListSchema.numberOfItems}) != itemListElement.length (${pkgListSchema.itemListElement.length})`
        );
    }
    for (const expectedPrice of [
        pkgs['adi-kailash-pithoragarh'].pricesByStartPoint.pithoragarh.priceInr,
        pkgs['adi-kailash-kathgodam'].pricesByStartPoint.kathgodam.priceInr,
        pkgs['adi-kailash-delhi'].pricesByStartPoint.delhi_ncr.priceInr,
        pkgs['khaliya-top'].pricesByStartPoint.pithoragarh.priceInr,
        pkgs['khaliya-top'].pricesByStartPoint.kathgodam.priceInr,
        pkgs['khaliya-top'].pricesByStartPoint.delhi_ncr.priceInr,
        pkgs['darma-valley'].pricesByStartPoint.delhi_dehradun.priceInr
    ]) {
        assert(hasPrice(idxPage.norm, expectedPrice), null, `index.html missing package price ₹${fmtInr(expectedPrice)}`);
    }
    assert(!idxPage.raw.includes('Punetha Bookstore'), null, 'index.html still contains old office landmark typo');
    pass('index.html package cards and JSON-LD verified against data/treks.json');

    // 6. Refund Policy parity across legal, FAQ, and Khaliya Top pages
    const pol = policies['standard-kumaon-yatra'];
    if (pol) {
        for (const legalFile of ['faq.html', 'refund-policy.html', 'khaliya-top.html']) {
            const page = readPage(legalFile);
            for (const tier of pol.cancellationTiers) {
                if (tier.refundPercent > 0) {
                    assert(
                        page.norm.includes(`${tier.refundPercent}%`),
                        null,
                        `${legalFile} missing refund tier ${tier.refundPercent}%`
                    );
                }
            }
        }
        pass('faq.html, refund-policy.html & khaliya-top.html verified against data/treks.json refundPolicies');
    }

    // 7. Server pricing authority reads data/treks.json
    const srvRaw = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
    assert(
        srvRaw.includes("data', 'treks.json'") && srvRaw.includes('/api/treks'),
        'server.js wired to data/treks.json & exposes /api/treks',
        'server.js must load data/treks.json and expose /api/treks'
    );

    return localErrors;
}

module.exports = { verifyTreksSync };

if (require.main === module) {
    console.log('\n--- Verifying Canonical data/treks.json Parity ---');
    const errs = verifyTreksSync();
    console.log('\n----------------------------------------');
    if (errs === 0) {
        console.log('\x1b[32m✔ ALL CANONICAL TREK DATA CHECKS PASSED!\x1b[0m\n');
        process.exit(0);
    } else {
        console.error(`\x1b[31m✖ FOUND ${errs} DRIFT / DATA ISSUE(S)!\x1b[0m\n`);
        process.exit(1);
    }
}
