/**
 * Rudraansh Yatra Asset & Schema Integrity Verification
 * Run with: npm test
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { verifyTreksSync } = require('./verify-treks-sync');
const { verifyMetadata } = require('./verify-metadata');

let errors = 0;

function pass(msg) {
    console.log(`\x1b[32m✔ PASS:\x1b[0m ${msg}`);
}

function fail(msg) {
    console.error(`\x1b[31m✖ FAIL:\x1b[0m ${msg}`);
    errors++;
}

console.log('\n--- 1. Verifying style.css Integrity ---');
const cssPath = path.join(__dirname, '..', 'style.css');
if (!fs.existsSync(cssPath)) {
    fail('style.css does not exist!');
} else {
    const cssStats = fs.statSync(cssPath);
    if (cssStats.size < 200000) {
        fail(`style.css is dangerously small (${cssStats.size} bytes). Expected > 200KB. Accidental truncation detected!`);
    } else {
        pass(`style.css file size is healthy (${(cssStats.size / 1024).toFixed(1)} KB)`);
    }

    const cssContent = fs.readFileSync(cssPath, 'utf8');
    if (cssContent.startsWith('root--color-')) {
        fail('style.css starts with corrupted unparsed token root--color-!');
    } else {
        pass('style.css root tokens are well-formed');
    }

    let openBraces = 0;
    let braceErrors = 0;
    for (let i = 0; i < cssContent.length; i++) {
        if (cssContent[i] === '{') openBraces++;
        else if (cssContent[i] === '}') {
            openBraces--;
            if (openBraces < 0) {
                braceErrors++;
                openBraces = 0;
            }
        }
    }
    if (openBraces !== 0 || braceErrors !== 0) {
        fail(`style.css has mismatched curly braces! Unclosed: ${openBraces}, Excess closing: ${braceErrors}`);
    } else {
        pass('style.css curly braces are 100% balanced');
    }
}

console.log('\n--- 2. Verifying Schema.org JSON-LD in HTML Pages ---');
const rootDir = path.join(__dirname, '..');
const htmlFiles = fs.readdirSync(rootDir).filter(f => f.endsWith('.html'));

htmlFiles.forEach(file => {
    const filePath = path.join(rootDir, file);
    const content = fs.readFileSync(filePath, 'utf8');
    const matches = content.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi);
    let count = 0;
    for (const match of matches) {
        count++;
        try {
            const parsed = JSON.parse(match[1]);
            if (!parsed['@context']) {
                fail(`${file} JSON-LD block #${count} is missing @context!`);
            }
        } catch (e) {
            fail(`${file} JSON-LD block #${count} failed to parse: ${e.message}`);
        }
    }
    if (count > 0) {
        pass(`${file} (${count} JSON-LD block${count > 1 ? 's' : ''} valid)`);
    }
});

console.log('\n--- 3. Verifying llms.txt Discovery ---');
const llmsPath = path.join(rootDir, 'llms.txt');
if (!fs.existsSync(llmsPath)) {
    fail('llms.txt file is missing from root!');
} else {
    const stats = fs.statSync(llmsPath);
    if (stats.size > 500) {
        pass(`llms.txt is present and indexed (${stats.size} bytes)`);
    } else {
        fail('llms.txt is unusually small');
    }
}

console.log('\n--- 4. Verifying Shared Header & Footer Consistency ---');
const canonicalHeaderPath = path.join(rootDir, 'components', 'header.html');
const canonicalFooterPath = path.join(rootDir, 'components', 'footer.html');
if (!fs.existsSync(canonicalHeaderPath) || !fs.existsSync(canonicalFooterPath)) {
    fail('Canonical components/header.html or components/footer.html is missing!');
} else {
    const normalizeLayout = (str) => str
        .replace(/\sclass="active"/g, '')
        .replace(/(\bclass="[^"]*)\s+active\b/g, '$1')
        .replace(/\r\n/g, '\n')
        .trim();
    const hashLayout = (str) => crypto.createHash('md5').update(normalizeLayout(str)).digest('hex');

    const expectedHeaderHash = hashLayout(fs.readFileSync(canonicalHeaderPath, 'utf8'));
    const expectedFooterHash = hashLayout(fs.readFileSync(canonicalFooterPath, 'utf8'));
    const excludedLayoutFiles = new Set(['admin.html', 'lead-details.html']);
    const publicRootHtml = fs.readdirSync(rootDir)
        .filter((f) => f.endsWith('.html') && !excludedLayoutFiles.has(f))
        .sort();
    const blogHtmlDir = path.join(rootDir, 'blog');
    const publicBlogHtml = fs.existsSync(blogHtmlDir)
        ? fs.readdirSync(blogHtmlDir).filter((f) => f.endsWith('.html')).sort().map((f) => path.join('blog', f))
        : [];
    const layoutTargets = [...publicRootHtml, ...publicBlogHtml];

    let layoutMismatches = 0;
    const requiredNavTokens = [
        'id="langSelectorWrap"',
        'With Patal Bhuvaneshwar',
        'href="/faq"',
        'href="/contact"',
        'href="/privacy-policy"',
        'href="/terms-and-conditions"',
        'href="/refund-policy"'
    ];

    layoutTargets.forEach((relFile) => {
        const html = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
        const hMatch = html.match(/<!--\s*SHARED:HEADER:START\s*-->[\s\S]*?<!--\s*SHARED:HEADER:END\s*-->/);
        const fMatch = html.match(/<!--\s*SHARED:FOOTER:START\s*-->[\s\S]*?<!--\s*SHARED:FOOTER:END\s*-->/);
        const displayName = relFile.replace(/\\/g, '/');

        if (!hMatch || hashLayout(hMatch[0]) !== expectedHeaderHash) {
            fail(`${displayName} header does not match components/header.html (run: npm run sync-layout)`);
            layoutMismatches++;
        }
        if (!fMatch || hashLayout(fMatch[0]) !== expectedFooterHash) {
            fail(`${displayName} footer does not match components/footer.html (run: npm run sync-layout)`);
            layoutMismatches++;
        }
        for (const token of requiredNavTokens) {
            if (!html.includes(token)) {
                fail(`${displayName} is missing shared layout element: ${token}`);
                layoutMismatches++;
            }
        }
        if (/<li\s+class="(?:dropdown|has-submenu)[^"]*\bactive\b/i.test(html)) {
            fail(`${displayName} has forbidden .active class on <li> dropdown/submenu element`);
            layoutMismatches++;
        }
        const appScriptCount = (html.match(/<script\b[^>]*src="\/app(?:\.min)?\.js\?v=2\.3"[^>]*>/g) || []).length;
        if (appScriptCount !== 1) {
            fail(`${displayName} has ${appScriptCount} /app(.min).js?v=2.3 script tags (expected 1)`);
            layoutMismatches++;
        }
    });

    if (layoutMismatches === 0) {
        pass(`All ${layoutTargets.length} public HTML pages share exact canonical Header & Footer components`);
    }
}

console.log('\n--- 5. Verifying Canonical data/treks.json & Zero Drift ---');
errors += verifyTreksSync({ pass, fail });

console.log('\n--- 6. Verifying Metadata, Titles, H1s, Year Policy & Modified Time ---');
errors += verifyMetadata({ pass, fail });

console.log('\n----------------------------------------');
if (errors === 0) {
    console.log('\x1b[32m✔ ALL INTEGRITY CHECKS PASSED SUCCESSFULLY!\x1b[0m\n');
    process.exit(0);
} else {
    console.error(`\x1b[31m✖ FOUND ${errors} INTEGRITY ISSUE(S). PLEASE FIX BEFORE DEPLOYING!\x1b[0m\n`);
    process.exit(1);
}
