/**
 * Site-wide Metadata Synchronization Utility
 * - Removes deprecated <meta name="keywords"> tags across all public HTML pages
 * - Aligns /khaliya-top title to approved <60 char copy
 * - Repairs malformed social title tags & enforces <title> == og:title == twitter:title
 * - Auto-calculates Homepage article:modified_time & JSON-LD dateModified from latest real content
 *
 * Run with: npm run sync-metadata
 */

const fs = require('fs');
const path = require('path');
const { getPublicHtmlFiles, computeLatestContentTimestamp } = require('../lib/metadata-sync');

const ROOT_DIR = path.resolve(__dirname, '..');
const KHALIYA_CANONICAL_TITLE = 'Khaliya Top Trek Guide, Munsiyari | Rudraansh Yatra';

function escapeAttr(val) {
    return String(val || '').replace(/"/g, '&quot;').trim();
}

function upsertMetaTag(html, attrName, attrValue, contentVal, insertAnchors = []) {
    const safeContent = escapeAttr(contentVal);
    // Match meta tag even if malformed extra quote tail existed on a single line (e.g. whats-included.html)
    const malformedOrNormalRe = new RegExp(
        `<meta\\b[^>]*\\b${attrName}=(["'])${attrValue}\\1[^>]*>`,
        'i'
    );
    const replacementTag = `<meta ${attrName}="${attrValue}" content="${safeContent}">`;

    if (malformedOrNormalRe.test(html)) {
        return html.replace(malformedOrNormalRe, replacementTag);
    }

    for (const anchorRe of insertAnchors) {
        const m = html.match(anchorRe);
        if (m) {
            const indentMatch = html.slice(0, m.index).match(/(?:^|\n)([ \t]*)$/);
            const indent = indentMatch ? indentMatch[1] : '    ';
            return html.replace(anchorRe, `${m[0]}\n${indent}${replacementTag}`);
        }
    }

    return html.replace(/<\/head>/i, `    ${replacementTag}\n</head>`);
}

function run() {
    const files = getPublicHtmlFiles(ROOT_DIR);
    let touched = 0;

    for (const rel of files) {
        const fullPath = path.join(ROOT_DIR, rel);
        const original = fs.readFileSync(fullPath, 'utf8');
        let html = original;

        // 1. Remove <meta name="keywords" ...> completely
        html = html.replace(/^[ \t]*<meta\b[^>]*\bname=(["'])keywords\1[\s\S]*?>[ \t]*\r?\n?/gim, '');
        html = html.replace(/<meta\b[^>]*\bname=(["'])keywords\1[\s\S]*?>/gi, '');

        // 2. Fix /khaliya-top accurate <60-char title
        if (rel === 'khaliya-top.html') {
            html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${KHALIYA_CANONICAL_TITLE}</title>`);
            html = html.replace(
                /("@type"\s*:\s*"WebPage"[\s\S]*?"name"\s*:\s*")[^"]*(")/i,
                `$1${KHALIYA_CANONICAL_TITLE}$2`
            );
        }

        // 3. Synchronize <title>, og:title, twitter:title on every concrete page
        if (rel !== 'blog.html') {
            const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
            if (titleMatch) {
                const titleText = titleMatch[1].replace(/\s+/g, ' ').trim();

                html = upsertMetaTag(html, 'property', 'og:title', titleText, [
                    /<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i,
                    /<meta\b[^>]*\bproperty=["']og:type["'][^>]*>/i,
                    /<meta\b[^>]*\bproperty=["']og:site_name["'][^>]*>/i,
                    /<link\b[^>]*\brel=["']canonical["'][^>]*>/i
                ]);

                html = upsertMetaTag(html, 'name', 'twitter:title', titleText, [
                    /<meta\b[^>]*\bname=["']twitter:site["'][^>]*>/i,
                    /<meta\b[^>]*\bname=["']twitter:card["'][^>]*>/i,
                    /<meta\b[^>]*\bproperty=["']og:title["'][^>]*>/i
                ]);
            }
        }

        if (html !== original) {
            fs.writeFileSync(fullPath, html, 'utf8');
            touched++;
            console.log(`Updated metadata in ${rel}`);
        }
    }

    // 4. Auto-calculate real latest content date & update Homepage article:modified_time + WebPage dateModified
    const indexPath = path.join(ROOT_DIR, 'index.html');
    const latest = computeLatestContentTimestamp(ROOT_DIR);
    const origIndex = fs.readFileSync(indexPath, 'utf8');
    let nextIndex = origIndex
        .replace(
            /(<meta\b[^>]*\bproperty=["']article:modified_time["'][^>]*\bcontent=["'])[^"']*(["'][^>]*>)/i,
            `$1${latest.iso}$2`
        )
        .replace(
            /("@type"\s*:\s*"WebPage"[\s\S]*?"dateModified"\s*:\s*")[^"]*(")/,
            `$1${latest.iso}$2`
        );

    if (nextIndex !== origIndex) {
        fs.writeFileSync(indexPath, nextIndex, 'utf8');
        console.log(`Auto-synced index.html modified_time -> ${latest.iso} (from ${latest.source})`);
    } else {
        console.log(`index.html modified_time already up to date (${latest.iso} from ${latest.source})`);
    }

    console.log(`\nsync-metadata complete (${touched} file(s) updated).`);
}

if (require.main === module) {
    run();
}

module.exports = { run, KHALIYA_CANONICAL_TITLE };
