const fs = require('fs');
const path = require('path');

const EXCLUDED_ROOT_HTML = new Set(['admin.html', 'lead-details.html']);

function getPublicHtmlFiles(rootDir) {
    const rootFiles = fs.readdirSync(rootDir)
        .filter((f) => f.endsWith('.html') && !EXCLUDED_ROOT_HTML.has(f))
        .sort();
    const blogDir = path.join(rootDir, 'blog');
    const blogFiles = fs.existsSync(blogDir)
        ? fs.readdirSync(blogDir)
            .filter((f) => f.endsWith('.html'))
            .sort()
            .map((f) => path.posix.join('blog', f))
        : [];
    return [...rootFiles, ...blogFiles];
}

function toIstIso(rawStr) {
    const s = String(rawStr || '').trim();
    if (!s || s.includes('{{')) return null;

    // Preserve explicit full timestamps cleanly
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(s)) {
        const ms = Date.parse(s);
        if (!Number.isFinite(ms)) return null;
        return { ms, iso: s };
    }

    // Date-only YYYY-MM-DD -> noon IST (+05:30)
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const iso = `${s}T12:00:00+05:30`;
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return null;
        return { ms, iso };
    }

    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return null;
    // Format as IST (+05:30)
    const istOffsetMs = 330 * 60 * 1000;
    const d = new Date(ms + istOffsetMs);
    const pad = (n) => String(n).padStart(2, '0');
    const iso = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+05:30`;
    return { ms, iso };
}

/**
 * Derive the real latest content timestamp across all non-homepage pages,
 * static blog files, data/treks.json lastAudited, and optional DB blog rows.
 */
function computeLatestContentTimestamp(rootDir, extraIsoDates = []) {
    const files = getPublicHtmlFiles(rootDir).filter((f) => f !== 'index.html' && f !== 'blog.html');
    let best = null;

    const consider = (raw, source) => {
        const parsed = toIstIso(raw);
        if (!parsed) return;
        if (!best || parsed.ms > best.ms) {
            best = { ...parsed, source };
        }
    };

    for (const rel of files) {
        const html = fs.readFileSync(path.join(rootDir, rel), 'utf8');

        for (const m of html.matchAll(/<meta\b[^>]*\bproperty=["']article:(?:modified|published)_time["'][^>]*\bcontent=["']([^"']+)["']/gi)) {
            consider(m[1], `${rel} (meta)`);
        }
        for (const m of html.matchAll(/"date(?:Modified|Published)"\s*:\s*"([^"]+)"/g)) {
            consider(m[1], `${rel} (json-ld)`);
        }
    }

    // Include canonical treks data catalog audit date if present
    const treksPath = path.join(rootDir, 'data', 'treks.json');
    if (fs.existsSync(treksPath)) {
        try {
            const treks = JSON.parse(fs.readFileSync(treksPath, 'utf8'));
            if (treks && treks.lastAudited) {
                consider(treks.lastAudited, 'data/treks.json');
            }
        } catch (_) {}
    }

    for (const extra of extraIsoDates || []) {
        consider(extra, 'dynamic-db');
    }

    return best || { ms: Date.parse('2026-11-22T12:45:00+05:30'), iso: '2026-11-22T12:45:00+05:30', source: 'fallback' };
}

module.exports = {
    EXCLUDED_ROOT_HTML,
    getPublicHtmlFiles,
    toIstIso,
    computeLatestContentTimestamp
};
