/**
 * Sync shared Header (components/header.html) and Footer (components/footer.html)
 * across all public HTML pages and blog static templates.
 *
 * Run with: node scripts/sync-components.js
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const HEADER_PATH = path.join(ROOT_DIR, 'components', 'header.html');
const FOOTER_PATH = path.join(ROOT_DIR, 'components', 'footer.html');
const EXCLUDED_ROOT_HTML = new Set(['admin.html', 'lead-details.html']);

const DESTINATION_PAGES = new Set([
    '/adi-kailash',
    '/adi-kailash-from-pithoragarh',
    '/adi-kailash-from-kathgodam',
    '/adi-kailash-from-delhi',
    '/adi-kailash-patal-bhuvaneshwar',
    '/adi-kailash-peak',
    '/om-parvat',
    '/khaliya-top',
    '/mt-kailash',
    '/darma-valley',
    '/panchachuli',
    '/patal-bhuvaneshwar',
    '/haat-kalika-temple',
    '/jageshwar-dham',
    '/kainchi-dham',
    '/chitai-golu-devta',
    '/kali-mata-temple-kalapani',
    '/kamakhya-devi-temple-pithoragarh',
    '/manokamna-temple',
    '/mostamanu-temple-pithoragarh'
]);

const ABOUT_PAGES = new Set([
    '/about',
    '/faq',
    '/contact',
    '/privacy-policy',
    '/terms-and-conditions',
    '/refund-policy'
]);

function getRouteForFile(relPath) {
    const normalized = relPath.replace(/\\/g, '/');
    if (normalized === 'index.html') return '/';
    if (normalized === 'blog.html' || normalized.startsWith('blog/')) return '/blogs';
    return '/' + normalized.replace(/\.html$/i, '');
}

function addActiveClassToTag(tagHtml) {
    if (/\bclass\s*=\s*"/i.test(tagHtml)) {
        return tagHtml.replace(/\bclass\s*=\s*"([^"]*)"/i, (m, cls) => {
            const parts = cls.split(/\s+/).filter(Boolean);
            if (!parts.includes('active')) parts.push('active');
            return `class="${parts.join(' ')}"`;
        });
    }
    return tagHtml.replace(/<(a|button)\b/i, '<$1 class="active"');
}

function applyActiveRouteToHeader(headerTemplate, route) {
    let out = headerTemplate;

    if (DESTINATION_PAGES.has(route)) {
        out = out.replace(/<button\b[^>]*class="[^"]*nav-dropdown-toggle[^"]*"[^>]*>/i, addActiveClassToTag);
        if (route.startsWith('/adi-kailash')) {
            out = out.replace(/<a\b[^>]*href="\/adi-kailash"[^>]*>/i, addActiveClassToTag);
        }
    } else if (ABOUT_PAGES.has(route)) {
        out = out.replace(/<a\b[^>]*href="\/about"[^>]*class="[^"]*nav-link[^"]*"[^>]*>/i, addActiveClassToTag);
    }

    if (route === '/' || DESTINATION_PAGES.has(route) || ABOUT_PAGES.has(route) ||
        route === '/whats-included' || route === '/gallery' || route === '/blogs') {
        const escapedRoute = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const navStart = out.indexOf('<nav');
        if (navStart !== -1) {
            const beforeNav = out.slice(0, navStart);
            let navPart = out.slice(navStart);
            navPart = navPart.replace(
                new RegExp(`<a\\b[^>]*href="${escapedRoute}"[^>]*>`, 'gi'),
                addActiveClassToTag
            );
            out = beforeNav + navPart;
        }
    }

    return out;
}

function cleanObsoleteTranslateBlocks(html) {
    let out = html;
    // Remove inline #google_translate_element div (injected on demand by app.js/app.min.js)
    out = out.replace(
        /\r?\n[ \t]*<!--(?:(?!-->)[\s\S])*?Google Translate(?:(?!-->)[\s\S])*?-->\s*(?=<div\s+id=["']google_translate_element["'])/gi,
        ''
    );
    out = out.replace(/\s*<div\s+id=["']google_translate_element["'][^>]*>\s*<\/div>/gi, '');

    // Evaluate each <script> element individually so [\s\S]*? never spans across tags
    out = out.replace(
        /(?:\r?\n[ \t]*<!--(?:(?!-->)[\s\S])*?(?:Google Translate|Script for mobile menu toggle)(?:(?!-->)[\s\S])*?-->)?\s*<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
        (full, attrs, body) => {
            if (/translate\.google\.com\/translate_a\/element\.js/i.test(attrs)) {
                return '';
            }
            const hasSharedOnlyGuard = !/currentBill|tab-btn|faq-question/.test(body);
            if (
                (body.includes('rudraSetLanguage') || body.includes('googleTranslateElementInit')) &&
                body.length < 7000 &&
                hasSharedOnlyGuard
            ) {
                return '';
            }
            if (
                body.includes('.menu-toggle') &&
                body.includes('.nav-menu') &&
                body.length < 700 &&
                hasSharedOnlyGuard
            ) {
                return '';
            }
            return full;
        }
    );

    out = out.replace(
        /\r?\n[ \t]*<!--\s*=*\s*(?:End )?(?:On-Demand )?Google Translate(?:\s+Init)?(?:\s*\([^)]*\))?\s*=*\s*-->/gi,
        ''
    );

    // Strip embedded Mobile Menu Toggle snippet inside page-specific inline scripts
    out = out.replace(
        /\r?\n[ \t]*\/\/\s*(?:Mobile Menu Toggle|Toggle Navbar Mobile Menu)\r?\n[ \t]*const menuToggle = document\.querySelector\('\.menu-toggle'\);\r?\n[ \t]*const navMenu = document\.querySelector\('\.nav-menu'\);\r?\n[ \t]*if \(menuToggle && navMenu\) \{[^}]*\{[^}]*\}[^}]*\}/g,
        ''
    );

    return out;
}

function replaceHeader(html, sharedHeader) {
    if (/<!--\s*SHARED:HEADER:START\s*-->[\s\S]*?<!--\s*SHARED:HEADER:END\s*-->/.test(html)) {
        return html.replace(
            /<!--\s*SHARED:HEADER:START\s*-->[\s\S]*?<!--\s*SHARED:HEADER:END\s*-->/,
            sharedHeader
        );
    }
    const topBarToHeaderRe = /(?:<!--\s*Top Bar\s*-->\s*)?<div class="top-bar">[\s\S]*?<\/header>/i;
    if (topBarToHeaderRe.test(html)) {
        return html.replace(topBarToHeaderRe, sharedHeader);
    }
    const headerOnlyRe = /(?:<!--\s*(?:Header|Header Navbar|Main Header)\s*-->\s*)?<header\b[^>]*>[\s\S]*?<\/header>/i;
    if (headerOnlyRe.test(html)) {
        return html.replace(headerOnlyRe, sharedHeader);
    }
    throw new Error('Could not find <header> anchor');
}

function replaceFooter(html, sharedFooter) {
    if (/<!--\s*SHARED:FOOTER:START\s*-->[\s\S]*?<!--\s*SHARED:FOOTER:END\s*-->/.test(html)) {
        return html.replace(
            /<!--\s*SHARED:FOOTER:START\s*-->[\s\S]*?<!--\s*SHARED:FOOTER:END\s*-->/,
            sharedFooter
        );
    }
    const footerRe = /(?:<!--\s*Footer\s*-->\s*)?<footer\b[^>]*>[\s\S]*?<\/footer>/i;
    if (footerRe.test(html)) {
        return html.replace(footerRe, sharedFooter);
    }
    if (/<\/main>/i.test(html)) {
        return html.replace(/<\/main>/i, `</main>\n\n${sharedFooter}`);
    }
    throw new Error('Could not find <footer> or </main> anchor');
}

function normalizeAssets(html, relPath) {
    let out = html;
    const normalized = relPath.replace(/\\/g, '/');

    // Remove obsolete gallery active override on homepage
    if (normalized === 'index.html') {
        out = out.replace(
            /\s*\/\*\s*FIX:\s*Gallery nav should not appear active\/gold on homepage\s*\*\/(?:(?!(?:<\/style>))[\s\S])*?header nav \.nav-link\[href="gallery"\]:hover\s*\{[^{}]*\}/i,
            ''
        );
    }

    // Upgrade inline Google Translate hide rules to cover modern VIpgJd / #goog-gt-vt feedback overlays
    out = out.replace(
        /\.goog-te-banner-frame,\s*\.goog-te-balloon-frame,\s*#goog-gt-tt,\s*\.goog-te-banner-frame\.skiptranslate\s*\{\s*display:\s*none\s*!important;\s*visibility:\s*hidden\s*!important;\s*\}/gi,
        `.goog-te-banner-frame,
        .goog-te-banner-frame.skiptranslate,
        .goog-te-balloon-frame,
        #goog-gt-tt,
        #goog-gt-vt,
        [id^="goog-gt-"],
        .goog-gt-tt,
        .VIpgJd-yAWNEb-L7lbkb,
        .VIpgJd-yAWNEb-hvhgNd,
        .VIpgJd-yAWNEb-nUpftc,
        .VIpgJd-yAWNEb-SIsr4b,
        .VIpgJd-ZVi9od-ORHb-OEVmcd,
        .VIpgJd-ZVi9od-aZ2wEe-wOHMyf,
        .VIpgJd-ZVi9od-l4eHX-hSRGPd,
        .goog-te-spinner-pos,
        iframe.skiptranslate,
        body > .skiptranslate:not(#google_translate_element) {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            width: 0 !important;
            height: 0 !important;
            overflow: hidden !important;
            pointer-events: none !important;
            position: absolute !important;
            left: -99999px !important;
        }`
    );

    // Ensure root-relative style.css cache-buster v=8.16 for all style.css consumers
    out = out.replace(/href=["'](?:\.\.\/|\/)?style\.css(?:\?v=[^"']*)?["']/gi, 'href="/style.css?v=8.16"');
    out = out.replace(/href=["']\/assets\/css\/theme-unslop\.css(?:\?v=[^"']*)?["']/gi, 'href="/assets/css/theme-unslop.css?v=1.4"');

    // Ensure single app.min.js?v=2.3 on index.html and single app.js?v=2.3 on other public pages
    const targetAppScript = normalized === 'index.html' ? '/app.min.js?v=2.3' : '/app.js?v=2.3';
    let appSeen = false;
    out = out.replace(
        /(?:\r?\n)?[ \t]*<script\b[^>]*src=["'](?:\.\.\/|\/)?app(?:\.min)?\.js(?:\?v=[^"']*)?["'][^>]*><\/script>/gi,
        (match) => {
            if (appSeen) return '';
            appSeen = true;
            const prefixMatch = match.match(/^(\r?\n[ \t]*|[ \t]*)/);
            const prefix = prefixMatch ? prefixMatch[1] : '';
            return `${prefix}<script src="${targetAppScript}" defer></script>`;
        }
    );
    if (!appSeen) {
        out = out.replace(/<\/body>/i, `    <script src="${targetAppScript}" defer></script>\n</body>`);
    }

    return out;
}

function collectTargetFiles() {
    const rootHtml = fs.readdirSync(ROOT_DIR)
        .filter((f) => f.endsWith('.html') && !EXCLUDED_ROOT_HTML.has(f))
        .sort();
    const blogDir = path.join(ROOT_DIR, 'blog');
    const blogHtml = fs.existsSync(blogDir)
        ? fs.readdirSync(blogDir).filter((f) => f.endsWith('.html')).sort().map((f) => path.join('blog', f))
        : [];
    return [...rootHtml, ...blogHtml];
}

function syncAllPages() {
    const headerTemplate = fs.readFileSync(HEADER_PATH, 'utf8').trim();
    const footerTemplate = fs.readFileSync(FOOTER_PATH, 'utf8').trim();
    const targets = collectTargetFiles();
    let updatedCount = 0;

    for (const relPath of targets) {
        const fullPath = path.join(ROOT_DIR, relPath);
        const original = fs.readFileSync(fullPath, 'utf8');
        const eol = original.includes('\r\n') ? '\r\n' : '\n';
        const route = getRouteForFile(relPath);
        const activeHeader = applyActiveRouteToHeader(headerTemplate, route).replace(/\r?\n/g, eol);
        const activeFooter = footerTemplate.replace(/\r?\n/g, eol);

        let updated = replaceHeader(original, activeHeader);
        updated = replaceFooter(updated, activeFooter);
        updated = cleanObsoleteTranslateBlocks(updated);
        updated = normalizeAssets(updated, relPath);

        if (!/<header\b/i.test(updated) || !/<footer\b/i.test(updated) || !/<\/body>/i.test(updated)) {
            throw new Error(`Structural invariant failed while syncing ${relPath}`);
        }
        if (updated.length < Math.min(3000, original.length)) {
            throw new Error(`Unexpected shrinkage (${original.length} -> ${updated.length}) on ${relPath}`);
        }

        if (updated !== original) {
            fs.writeFileSync(fullPath, updated, 'utf8');
            updatedCount++;
            console.log(`Synced: ${relPath.replace(/\\/g, '/')} (route=${route})`);
        }
    }

    console.log(`\nShared Header/Footer sync complete: ${updatedCount}/${targets.length} file(s) updated.`);
}

syncAllPages();
