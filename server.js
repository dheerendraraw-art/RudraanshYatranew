const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

dotenv.config();
for (const envCandidate of [
    path.resolve(__dirname, '.env'),
    path.resolve(__dirname, '../.env'),
    path.resolve(__dirname, '../../nodejs/.env'),
    path.resolve(__dirname, '../../../nodejs/.env'),
    path.resolve(__dirname, '../../../../nodejs/.env'),
    path.resolve(__dirname, '../../../../.env'),
    path.resolve(__dirname, '../../../../public_html/.env'),
    path.resolve(__dirname, '../../../public_html/.env')
]) {
    if (fs.existsSync(envCandidate)) {
        dotenv.config({ path: envCandidate, override: false });
    }
}
const HOSTINGER_PORT = process.env.PORT;

// Catch uncaught exceptions and unhandled promise rejections to prevent process crash (503 Service Unavailable)
process.on('uncaughtException', (err) => {
    console.error('[CRITICAL] Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('[CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
});

const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const PDFDocument = require('pdfkit');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { getBlogEnhancement } = require('./blog-enhancers');
const { computeLatestContentTimestamp } = require('./lib/metadata-sync');
const {
    LINK_HEADER_VALUE,
    ADI_KAILASH_LINK_HEADER,
    DARMA_VALLEY_LINK_HEADER,
    KHALIYA_TOP_LINK_HEADER,
    buildLinkHeader,
    acceptsMarkdown,
    loadTreksData,
    getServerCard,
    getHomepageMarkdown,
    getAdiKailashMarkdown,
    getDarmaValleyMarkdown,
    getKhaliyaTopMarkdown,
    htmlToBlogMarkdown,
    handleMcpRequest,
    setMcpCorsHeaders
} = require('./lib/agent-ready');

// Rate limiter for admin login — max 10 failed attempts per IP per 15 minutes
const adminLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    skipSuccessfulRequests: true,
    message: { error: 'Too many failed login attempts. Please try again in 15 minutes.' },
    standardHeaders: true,
    legacyHeaders: false,
});

// Rate limiters for public inquiry, lookup, and payment endpoints
const publicFormLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many submissions from this IP. Please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const paymentLookupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: { error: 'Too many invoice lookup attempts. Please wait a few minutes and try again.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const paymentOrderLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: { error: 'Too many payment requests. Please wait a few minutes and try again.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const reviewsLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { error: 'Rate limit exceeded. Please try again shortly.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
    console.warn('[SECURITY] JWT_SECRET is not set in environment; generated ephemeral secret for this process.');
}

const ALLOWED_UPLOAD_BUCKETS = new Set(['blog-images', 'gallery-images']);
const ALLOWED_IMAGE_MIMES = new Map([
    ['image/jpeg', 'jpg'],
    ['image/jpg', 'jpg'],
    ['image/png', 'png'],
    ['image/webp', 'webp'],
    ['image/gif', 'gif']
]);

function hasValidImageSignature(buffer, mime) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
    if (mime === 'image/jpeg' || mime === 'image/jpg') {
        return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (mime === 'image/png') {
        return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    }
    if (mime === 'image/gif') {
        const hdr = buffer.slice(0, 6).toString('ascii');
        return hdr === 'GIF87a' || hdr === 'GIF89a';
    }
    if (mime === 'image/webp') {
        return buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
    }
    return false;
}

const storage = multer.memoryStorage();
const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (!ALLOWED_IMAGE_MIMES.has((file.mimetype || '').toLowerCase())) {
            return cb(new Error('Only JPG, PNG, WebP, or GIF image uploads are permitted.'));
        }
        cb(null, true);
    }
});

const app = express();
app.disable('x-powered-by');
// Trust reverse proxy (Hostinger / CDN) so rate-limiter uses real client IP instead of sharing one bucket
app.set('trust proxy', 1);
app.use(compression({ level: 6 }));
app.use(express.json({
    limit: '2mb',
    verify: (req, res, buf) => {
        if (req.originalUrl && req.originalUrl.startsWith('/api/webhooks/')) {
            req.rawBody = buf;
        }
    }
}));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

// Canonical Domain & Clean URL Enforcement (prevents duplicate host / .html variants)
app.use((req, res, next) => {
    const rawHost = (req.headers.host || '').toLowerCase().split(':')[0];
    const queryIdx = (req.originalUrl || '').indexOf('?');
    const querySuffix = queryIdx !== -1 ? req.originalUrl.slice(queryIdx) : '';
    const safePath = (req.path || '/').replace(/^\/+/, '/');

    if (rawHost === 'www.rudraanshyatra.com') {
        return res.redirect(301, `https://rudraanshyatra.com${safePath}${querySuffix}`);
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/index(?:\.html)?$/i.test(safePath)) {
        return res.redirect(301, `/${querySuffix}`);
    }

    const excludedHtml = new Set(['/admin.html', '/lead-details.html', '/payment.html']);
    if ((req.method === 'GET' || req.method === 'HEAD') && safePath.toLowerCase().endsWith('.html') && !excludedHtml.has(safePath.toLowerCase())) {
        const cleanPath = safePath.replace(/\.html$/i, '') || '/';
        if (!cleanPath.startsWith('/blog')) {
            const targetHtmlFile = path.join(__dirname, `${cleanPath.replace(/^\/+/, '')}.html`);
            if (fs.existsSync(targetHtmlFile)) {
                return res.redirect(301, `${cleanPath}${querySuffix}`);
            }
        }
    }
    next();
});

// HTTP Security Headers
app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self), payment=(self)');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});

// Serve static files with aggressive 1-year immutable cache headers for images, fonts, css, and js
app.use('/assets', express.static(path.join(__dirname, 'assets'), {
    maxAge: '1y',
    immutable: true,
    dotfiles: 'deny'
}));

// Server-side Token Revocation / Blacklist & short-lived live role cache
const tokenBlacklist = new Set();
const authUserCache = new Map(); // id -> { role, username, uuid_mapping, cachedAt }
const AUTH_USER_CACHE_TTL_MS = 60 * 1000;

function invalidateAuthUserCache(userId) {
    if (userId) authUserCache.delete(String(userId));
    else authUserCache.clear();
}

// Security Helpers
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidUuid(val) {
    return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function sanitizeImageUrl(url, fallback = '/assets/images/adi-kailash-hero.webp') {
    if (!url || typeof url !== 'string') return fallback;
    const trimmed = url.trim();
    if (/^(javascript|data|vbscript):/i.test(trimmed)) return fallback;
    if (trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('/') || trimmed.startsWith('assets/')) {
        return escapeHtml(trimmed);
    }
    return fallback;
}

function sanitizeSlugStrict(raw) {
    return String(raw || '')
        .trim()
        .replace(/\.html$/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '');
}

function sanitizeBlogHtml(html) {
    if (!html || typeof html !== 'string') return '';
    // Preserve valid JSON-LD structured data scripts while stripping executable scripts/handlers/frames
    return String(html)
        .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs, inner) => {
            if (/type\s*=\s*["']application\/ld\+json["']/i.test(attrs || '')) {
                try {
                    const parsed = JSON.parse(inner);
                    return `<script type="application/ld+json">${JSON.stringify(parsed)}</script>`;
                } catch (e) {
                    return '';
                }
            }
            return '';
        })
        .replace(/<(iframe|object|embed|applet|base|meta|link)\b[\s\S]*?(?:<\/\1>|\/?>)/gi, '')
        .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
        .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\b(href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (full, attr, dq, sq, uq) => {
            const rawVal = dq !== undefined ? dq : (sq !== undefined ? sq : (uq || ''));
            const decoded = rawVal
                .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
                .replace(/&#([0-9]+);?/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
                .replace(/[\s\u0000-\u001f]+/g, '');
            if (/^(?:javascript|vbscript|data:text\/html)/i.test(decoded)) {
                return `${attr}="#"`;
            }
            return full;
        });
}

function pickFields(source, allowedKeys) {
    const out = {};
    if (!source || typeof source !== 'object' || Array.isArray(source)) return out;
    for (const key of allowedKeys) {
        if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
            out[key] = source[key];
        }
    }
    return out;
}

function maskPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length < 4) return '******';
    return '******' + digits.slice(-4);
}

function getLast4Digits(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : '';
}

function signPdfToken(billId, bookingId) {
    const exp = Date.now() + 2 * 60 * 60 * 1000; // 2 hours
    const payload = `${billId}|${bookingId}|${exp}`;
    const sig = crypto.createHmac('sha256', JWT_SECRET).update(payload).digest('hex');
    return Buffer.from(`${payload}|${sig}`, 'utf8').toString('base64url');
}

function verifyPdfToken(token, billId, bookingId) {
    try {
        if (!token || typeof token !== 'string') return false;
        const decoded = Buffer.from(token, 'base64url').toString('utf8');
        const parts = decoded.split('|');
        if (parts.length !== 4) return false;
        const [tBillId, tBookingId, tExpStr, tSig] = parts;
        if (String(tBillId) !== String(billId) || String(tBookingId) !== String(bookingId)) return false;
        const exp = parseInt(tExpStr, 10);
        if (!exp || Date.now() > exp) return false;
        const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${tBillId}|${tBookingId}|${tExpStr}`).digest('hex');
        return expectedSig.length === tSig.length &&
            crypto.timingSafeEqual(Buffer.from(expectedSig, 'utf8'), Buffer.from(tSig, 'utf8'));
    } catch (e) {
        return false;
    }
}

function getStaffOwnBookingsFilter(user) {
    const uid = (user && user.uuid_mapping && isValidUuid(user.uuid_mapping)) ? user.uuid_mapping : null;
    return uid;
}

const TREKS_DATA_PATH = path.join(__dirname, 'data', 'treks.json');
function getTreksCatalog() {
    try {
        return JSON.parse(fs.readFileSync(TREKS_DATA_PATH, 'utf8'));
    } catch (err) {
        console.error('[TREKS] Failed to load data/treks.json:', err.message);
        return { packages: {}, refundPolicies: {} };
    }
}
const TREKS_CATALOG = getTreksCatalog();

function resolveCatalogPackageUnitPrice(packageName) {
    const p = String(packageName || '').toLowerCase().trim();
    if (!p) return null;
    if (p.includes('mt. kailash') || p.includes('mount kailash')) return null; // Price on request
    const pkgs = (TREKS_CATALOG && TREKS_CATALOG.packages) || {};
    const priceOf = (id, variant, fallback) =>
        (pkgs[id] && pkgs[id].pricesByStartPoint && pkgs[id].pricesByStartPoint[variant] && Number(pkgs[id].pricesByStartPoint[variant].priceInr)) || fallback;

    if (p.includes('adi kailash') && (p.includes('patal') || p.includes('bhuvaneshwar'))) {
        if (p.includes('kathgodam')) return priceOf('adi-kailash-patal-bhuvaneshwar', 'kathgodam', 34000);
        if (p.includes('delhi')) return priceOf('adi-kailash-patal-bhuvaneshwar', 'delhi_ncr', 39000);
        return priceOf('adi-kailash-patal-bhuvaneshwar', 'pithoragarh', 22000);
    }
    if (p.includes('adi kailash')) {
        if (p.includes('pithoragarh')) return priceOf('adi-kailash-pithoragarh', 'pithoragarh', 18000);
        if (p.includes('kathgodam')) return priceOf('adi-kailash-kathgodam', 'kathgodam', 30000);
        if (p.includes('delhi')) return priceOf('adi-kailash-delhi', 'delhi_ncr', 35000);
        return priceOf('adi-kailash-delhi', 'delhi_ncr', 35000);
    }
    if (p.includes('darma valley')) {
        if (p.includes('pithoragarh')) return priceOf('darma-valley', 'pithoragarh', 15000);
        return priceOf('darma-valley', 'delhi_dehradun', 24999);
    }
    if (p.includes('khaliya top')) {
        if (p.includes('kathgodam')) return priceOf('khaliya-top', 'kathgodam', 18000);
        if (p.includes('delhi')) return priceOf('khaliya-top', 'delhi_ncr', 22000);
        return priceOf('khaliya-top', 'pithoragarh', 9500);
    }
    if (p.includes('panchachuli')) return priceOf('panchachuli-base-camp', 'pithoragarh', 18500);
    if (p.includes('patal bhuvaneshwar')) return priceOf('patal-bhuvaneshwar', 'pithoragarh', 7500);
    return null;
}

function resolvePromoDiscountPercent(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return 0;
    const fullCoupon = (process.env.DISCOUNT_COUPON_CODE || 'RUDRA10').toUpperCase();
    const partialCoupon = (process.env.DISCOUNT_PARTIAL_COUPON_CODE || 'RUDRA5').toUpperCase();
    if (code === 'WEB10' || code === fullCoupon) return 10;
    if (code === 'RUDRAANSH' || code === partialCoupon) return 5;
    return 0;
}

// Authentication Middleware
async function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Access token required' });
    if (tokenBlacklist.has(token)) {
        return res.status(401).json({ error: 'Token has been revoked. Please log in again.' });
    }

    let decoded;
    try {
        decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }

    // Re-validate account existence & current role from DB (cached briefly for 60s)
    if (supabase && decoded && decoded.id) {
        const cacheKey = String(decoded.id);
        const cached = authUserCache.get(cacheKey);
        if (cached && (Date.now() - cached.cachedAt < AUTH_USER_CACHE_TTL_MS)) {
            if (!cached.exists) {
                return res.status(401).json({ error: 'Account is no longer active. Please log in again.' });
            }
            req.user = {
                ...decoded,
                role: cached.role,
                username: cached.username,
                uuid_mapping: cached.uuid_mapping
            };
            return next();
        }
        try {
            const { data: liveUser, error } = await supabase
                .from('staff_credentials')
                .select('id, username, role, uuid_mapping')
                .eq('id', decoded.id)
                .maybeSingle();
            if (!error) {
                if (!liveUser) {
                    authUserCache.set(cacheKey, { exists: false, cachedAt: Date.now() });
                    return res.status(401).json({ error: 'Account not found. Please log in again.' });
                }
                const normalizedRole = (liveUser.role || 'staff').toLowerCase().trim() === 'admin' ? 'admin' : 'staff';
                authUserCache.set(cacheKey, {
                    exists: true,
                    role: normalizedRole,
                    username: liveUser.username,
                    uuid_mapping: liveUser.uuid_mapping || '',
                    cachedAt: Date.now()
                });
                req.user = {
                    ...decoded,
                    role: normalizedRole,
                    username: liveUser.username,
                    uuid_mapping: liveUser.uuid_mapping || ''
                };
                return next();
            }
        } catch (dbCheckErr) {
            console.warn('[Auth] DB verification fallback warning:', dbCheckErr.message);
        }
    }

    req.user = decoded;
    next();
}

function requireAdmin(req, res, next) {
    if (req.user && req.user.role === 'admin') {
        next();
    } else {
        res.status(403).json({ error: 'Administrator role required' });
    }
}

const PORT = HOSTINGER_PORT || process.env.PORT || 3000;

// Initialize Razorpay Client from environment variables
const razorpayKeyId = process.env.RAZORPAY_KEY_ID;
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;
let razorpay = null;
if (razorpayKeyId && razorpayKeySecret) {
    try {
        razorpay = new Razorpay({
            key_id: razorpayKeyId,
            key_secret: razorpayKeySecret
        });
    } catch (err) {
        console.error('[Razorpay] Failed to initialize client:', err);
    }
}


// Initialize Supabase Client (Singleton) — load credentials from environment
let supabaseInstance = null;
function getSupabase() {
    if (!supabaseInstance) {
        const url = process.env.SUPABASE_URL;
        const key = process.env.SUPABASE_KEY;
        if (url && key) {
            try {
                supabaseInstance = createClient(url, key);
            } catch (e) {
                console.error('Error initializing Supabase client:', e.message);
            }
        } else {
            console.warn('[SECURITY] SUPABASE_URL or SUPABASE_KEY environment variable missing.');
        }
    }
    return supabaseInstance;
}
const supabase = getSupabase();


// Helper to pre-render blogs HTML
// Helper to convert titles to URL-safe slugs
function slugify(text) {
    return text
        .toString()
        .toLowerCase()
        .replace(/\s+/g, '-')           // Replace spaces with -
        .replace(/[^\w\-]+/g, '')       // Remove all non-word chars
        .replace(/\-\-+/g, '-')         // Replace multiple - with single -
        .replace(/^-+/, '')             // Trim - from start
        .replace(/-+$/, '');            // Trim - from end
}

// Helper to pre-render blogs HTML
function renderBlogsHtml(blogs) {
    if (!blogs || blogs.length === 0) {
        // Fallback to static high-priority curated blogs
        blogs = [
            {
                id: 'khaliya-top-closed-dec-27-29-2026',
                title: 'Khaliya Top Closed Dec 27–29, 2026: Official Video Update',
                slug: 'khaliya-top-trek-closed-27-to-29-december-2026-official-update',
                category: 'Yatra Updates',
                image_url: 'assets/images/khaliya-top.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-12-28T08:15:00.000Z',
                content: 'Khaliya Top Trek restricted Dec 27–29, 2026 due to heavy snowfall warning. Watch official checkpost video, night-stay ban rules and reopening status.'
            },
            {
                id: 'panchachuli-peaks-range-guide',
                title: 'Panchachuli Peaks Guide: Heights, Legend & Viewpoints',
                slug: 'panchachuli-peaks-range-height-guide',
                category: 'Expedition Guide',
                image_url: 'assets/images/Panchacholi.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-12-22T12:30:00.000Z',
                content: 'Exact heights of Panchachuli I to V (6,312–6,904 m), first ascent records, Meola Glacier approach, and best sunrise viewpoints from Khaliya Top and Darma Valley.'
            },
            {
                id: 'mount-rajrambha-peak-guide',
                title: 'Mt. Rajrambha (6,537 m): Location, Ascent & View Guide',
                slug: 'mount-rajrambha-peak-height-guide',
                category: 'Expedition Guide',
                image_url: 'assets/images/panchachuli-trek.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-12-22T12:25:00.000Z',
                content: 'Field guide to Mt. Rajrambha (6,537 m / 21,447 ft) in Pithoragarh, Kumaon: coordinates, 1971 first ascent, Kalabaland Glacier, and Khaliya Top views.'
            },
            {
                id: 'hardeol-trishuli-peaks-guide',
                title: 'Hardeol (7,151 m) & Trishuli (7,074 m): Peak Guide',
                slug: 'hardeol-and-trishuli-peaks-guide',
                category: 'Expedition Guide',
                image_url: 'assets/images/adi-kailash-panchachuli.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-12-22T12:20:00.000Z',
                content: 'Field guide to Hardeol (7,151 m) and Trishuli / Tirsuli (7,074 m) above Milam Glacier: coordinates, 1966 & 1978 first ascents, and Tirsuli vs Trisul explained.'
            },
            {
                id: 'nanda-devi-nanda-kot-guide',
                title: 'Nanda Devi (7,816 m) & Nanda Kot (6,861 m) View Guide',
                slug: 'nanda-devi-and-nanda-kot-guide',
                category: 'Expedition Guide',
                image_url: 'assets/images/khaliya-top.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-12-22T12:15:00.000Z',
                content: 'Heights, 1936 & 1939 ascents, and the 1982 sanctuary closure of Nanda Devi West (7,816 m), East (7,434 m), and Nanda Kot (6,861 m) seen from Munsiyari.'
            },
            {
                id: 'adi-kailash-first-batch-sept-20',
                title: 'Adi Kailash Permits Start Sept 20: 1st Autumn Batch (25 Yatris) Successfully Completes Yatra [Ground Report 2026]',
                slug: 'adi-kailash-permits-open-first-batch-completes-yatra-september-2026',
                image_url: 'assets/images/om-parvat-group.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-09-25T08:45:00.000Z',
                content: 'Live Ground Report: Adi Kailash online permits officially resumed on Sept 20, 2026. Rudraansh Yatra\'s 1st Autumn batch of 25 yatris has safely completed Adi Kailash & Om Parvat darshan. Read road status, checkposts & October booking guide.'
            },
            {
                id: 'adi-kailash-ilp-revised',
                title: 'Adi Kailash ILP Date Revised to Sept 20, 2026 (From Sept 15 Update)',
                slug: 'adi-kailash-ilp-date-revised-to-september-20-2026-updated-from-sept-15',
                image_url: 'https://ysnzxvvsegmkmkepclti.supabase.co/storage/v1/object/public/blog-images/file_1789381296324_429.jpeg',
                author: 'Dheerendra Rautela',
                created_at: '2026-09-14T10:21:37.000Z',
                content: 'Online Inner Line Permit (ILP) issuance for Adi Kailash and Om Parvat Yatra has been officially postponed to September 20, 2026 by SDM Dharchula due to late-monsoon rain and active BRO road clearance.'
            },
            {
                id: 'adi-kailash-closing-date',
                title: 'When Does Adi Kailash Yatra 2026 Close for Winter? Closing Dates, Snowfall & Last Batch Guide',
                slug: 'when-does-adi-kailash-yatra-2026-close-for-winter',
                image_url: 'assets/images/adi-kailash-winter-closing.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-09-09T08:00:00.000Z',
                content: 'Complete winter closing dates for Adi Kailash and Om Parvat Yatra 2026. Official closure schedule, ITBP checkpoint cutoff dates, transhumance migration (Kooch), and final autumn batch booking guidelines.'
            },
            {
                id: 'adi-vs-mt-kailash',
                title: "Adi Kailash vs. Kailash Mansarovar: What's the Real Difference? (2027 Guide)",
                slug: 'adi-kailash-vs-kailash-mansarovar-real-difference',
                image_url: 'assets/images/adi-kailash-parvat.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-09-05T08:00:00.000Z',
                content: 'A neutral, high-altitude comparison between Adi Kailash in Uttarakhand and Kailash Mansarovar in Tibet. Detailed breakdown of permit ease, passport requirements, physical difficulty, and cost differences.'
            },
            {
                id: 'adi-kailash-guide-2026',
                title: 'Adi Kailash Yatra Complete Guide 2027',
                slug: 'adi-kailash-yatra-complete-guide-2026',
                image_url: 'assets/images/adi-kailash-hero.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-08-20T08:00:00.000Z',
                content: 'Everything you need to know before visiting Adi Kailash and Om Parvat. Complete route details from Pithoragarh, Kathgodam, and Delhi, permit checklists, altitude acclimation, and packing essentials.'
            },
            {
                id: 'om-parvat-darshan-guide',
                title: 'Om Parvat Darshan Guide 2027: Witness the Sacred "ॐ" in Snow',
                slug: 'om-parvat-darshan-complete-guide-2026',
                image_url: 'assets/images/om-parvat.webp',
                author: 'Dheerendra Rautela',
                created_at: '2026-08-15T08:00:00.000Z',
                content: 'How to view the snow OM from Nabidhang viewpoint (4,246m) in Vyas Valley. Best morning viewing times, road conditions, 4x4 Bolero transport, and spiritual legends of this divine phenomenon.'
            },
            {
                id: 'adi-kailash-cost-budget-guide',
                title: 'Adi Kailash Yatra Cost 2027: Packages & Budget Guide',
                slug: 'adi-kailash-yatra-cost-package-price-breakdown-budget-guide',
                image_url: 'assets/images/adi-kailash-yatra-cost-budget-group.webp?v=3',
                author: 'Dheerendra Rautela',
                created_at: '2026-08-18T06:00:00.000Z',
                content: 'Adi Kailash Yatra cost 2027 breakdown: ₹18,000 ex-Pithoragarh, ₹30,000 ex-Kathgodam, ₹35,000 ex-Delhi, Patal Bhuvaneshwar extensions (₹22,000–₹39,000), 4x4 Bolero hire rates, Gunji homestays, and SDM ILP permit fees.'
            }
        ];
    }

    let html = '';
    blogs.forEach(blog => {
        const dateStr = new Date(blog.created_at).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
        });

        // Strip all non-content blocks: script, style, noscript, nav (ToC), table, figure, aside
        let rawContent = (blog.content || '')
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
            .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
            .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
            .replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, ' ')
            .replace(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi, ' ')
            .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, ' ')
            .replace(/<section[^>]*class="[^"]*aeo[^"]*"[^>]*>[\s\S]*?<\/section>/gi, ' ')
            .replace(/<div[^>]*class="[^"]*cta[^"]*"[^>]*>[\s\S]*?<\/div>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/&(nbsp|amp|bull|mdash|ndash|rsquo|lsquo|ldquo|rdquo|quot|lt|gt);/gi, (m, ent) => {
                const map = { nbsp: ' ', amp: '&', bull: '·', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', quot: '"', lt: '<', gt: '>' };
                return map[ent.toLowerCase()] || ' ';
            })
            .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
            .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
            .replace(/\|?[-:\s|]{3,}\|?/g, ' ')
            .replace(/\|/g, ' ')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/\*([^*]+)\*/g, '$1')
            .replace(/(^|\s)#{1,6}\s+/g, ' ')
            .replace(/\s+---\s+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        // Try to extract first real prose paragraph (at least 80 chars, starts with a word not a number/label)
        const paraMatches = rawContent.match(/[A-Z][a-z][^.!?]{78,}[.!?]/g);
        if (paraMatches && paraMatches.length > 0) {
            // Skip matches that look like stat labels or header text (all caps or short words)
            const prosePara = paraMatches.find(p => {
                const wordCount = p.split(/\s+/).length;
                const hasVerb = /\b(is|are|was|were|has|have|had|will|can|held|organized|features|runs|took|completed|covers|includes|offers|provides|marks|serves|situated|plays|transforms|manages|represents|attacked|designed|bringing|seeking|traverse)\b/i.test(p);
                return wordCount >= 12 && hasVerb;
            });
            if (prosePara) {
                rawContent = prosePara + ' ' + rawContent.substring(rawContent.indexOf(prosePara) + prosePara.length).trim();
            }
        }

        // Remove duplicate title heading from start of excerpt if present
        const titleClean = (blog.title || '').replace(/[^\w\s]/gi, '').toLowerCase();
        if (rawContent.toLowerCase().startsWith(titleClean)) {
            rawContent = rawContent.substring(titleClean.length).trim();
        }

        const excerpt = rawContent.substring(0, 150) + (rawContent.length > 150 ? '...' : '');

        // Estimate read time (approx 200 words per minute)
        const wordCount = rawContent.split(/\s+/).length;
        const readTime = Math.max(1, Math.ceil(wordCount / 200)) + ' min read';

        // Assign category accurately (title/slug specificity before general keywords so updates aren't swallowed)
        const VALID_CATEGORIES = new Set(['Expedition Guide', 'Yatra Updates', 'Permits & Guidelines', 'Senior Safety & Tips', 'Border News']);
        let category = VALID_CATEGORIES.has(blog.category) ? blog.category : 'Expedition Guide';
        const titleLower = (blog.title || '').toLowerCase();
        const slugLower = (blog.slug || '').toLowerCase();
        const topicText = `${titleLower} ${slugLower}`;

        if (!VALID_CATEGORIES.has(blog.category)) {
            if (topicText.includes('china') || topicText.includes('lipulekh') || topicText.includes('traders') || (topicText.includes('mansarovar') && !topicText.includes('vs'))) {
                category = 'Border News';
            } else if (topicText.includes('status') || topicText.includes('suspended') || topicText.includes('suspension') || topicText.includes('reopening') || topicText.includes('closure') || topicText.includes('close-for-winter') || topicText.includes('closed') || topicText.includes('kapat') || topicText.includes('postponed') || topicText.includes('revised') || topicText.includes('first-batch') || topicText.includes('first batch') || topicText.includes('permits start') || topicText.includes('permits-open') || topicText.includes('parikrama-run') || topicText.includes('parikrama run')) {
                category = 'Yatra Updates';
            } else if (topicText.includes('senior') || topicText.includes('safe') || topicText.includes('safety') || topicText.includes('solo female') || topicText.includes('packing') || topicText.includes('5 things') || topicText.includes('5-things') || topicText.includes('checklist') || topicText.includes('difficulty') || topicText.includes('beginners')) {
                category = 'Senior Safety & Tips';
            } else if (topicText.includes('permit') || topicText.includes('ilp') || topicText.includes('guideline')) {
                category = 'Permits & Guidelines';
            }
        }

        const slug = sanitizeSlugStrict(blog.slug || slugify(blog.title)) || 'article';
        const imageUrl = sanitizeImageUrl(blog.image_url, 'assets/images/adi-kailash-hero.webp');
        const safeId = escapeHtml(blog.id);
        const safeTitle = escapeHtml(blog.title || '');
        const safeTitleLc = escapeHtml((blog.title || '').toLowerCase());
        const safeExcerptLc = escapeHtml(rawContent.toLowerCase());
        const safeExcerpt = escapeHtml(excerpt);
        const safeAuthor = escapeHtml(blog.author || 'Dheerendra Rautela');
        const safeCategory = escapeHtml(category);

        html += `
            <article class="blog-card" id="blog-post-${safeId}" data-category="${safeCategory}" data-title="${safeTitleLc}" data-excerpt="${safeExcerptLc}">
                <div class="blog-card-img-wrap">
                    <img src="${imageUrl}" alt="${safeTitle} - Sacred Himalayan Travel Diary & Expedition in Kumaon Uttarakhand" class="blog-card-img" width="380" height="210" loading="lazy" decoding="async" onerror="this.src='assets/images/adi-kailash-hero.webp'">
                    <span class="blog-card-badge">${safeCategory}</span>
                </div>
                <div class="blog-card-content">
                    <div class="blog-card-meta">
                        <span><i class="fa-solid fa-user" style="color: var(--color-gold);"></i> By ${safeAuthor}</span>
                        <span>•</span>
                        <span><i class="fa-solid fa-calendar-days" style="color: var(--color-gold);"></i> Published: ${escapeHtml(dateStr)}</span>
                        <span>•</span>
                        <span><i class="fa-solid fa-clock" style="color: var(--color-gold);"></i> ${escapeHtml(readTime)}</span>
                    </div>
                    <h3 class="blog-card-title"><a href="/blog/${slug}">${safeTitle}</a></h3>
                    <p class="blog-card-excerpt">${safeExcerpt}</p>
                    <div class="blog-card-footer">
                        <a href="/blog/${slug}" class="blog-card-link">Read Full Story <i class="fa-solid fa-arrow-right"></i></a>
                    </div>
                </div>
            </article>
        `;
    });
    return html;
}

let cachedSharedComponents = null;
function loadSharedComponents() {
    if (cachedSharedComponents) return cachedSharedComponents;
    try {
        const headerPath = path.join(__dirname, 'components', 'header.html');
        const footerPath = path.join(__dirname, 'components', 'footer.html');
        if (fs.existsSync(headerPath) && fs.existsSync(footerPath)) {
            cachedSharedComponents = {
                header: fs.readFileSync(headerPath, 'utf8').trim(),
                footer: fs.readFileSync(footerPath, 'utf8').trim()
            };
        }
    } catch (e) {
        // Fallback silently to pre-synced markers in static HTML templates
    }
    return cachedSharedComponents;
}

function applySharedLayout(html, activeRoute) {
    const components = loadSharedComponents();
    if (!components) return html;

    let headerHtml = components.header;
    if (activeRoute) {
        const escapedRoute = activeRoute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const navStart = headerHtml.indexOf('<nav');
        if (navStart !== -1) {
            const beforeNav = headerHtml.slice(0, navStart);
            const navPart = headerHtml.slice(navStart).replace(
                new RegExp(`<a\\b[^>]*href="${escapedRoute}"[^>]*>`, 'gi'),
                (tag) => /\bclass\s*=\s*"/i.test(tag)
                    ? tag.replace(/\bclass\s*=\s*"([^"]*)"/i, (m, cls) => cls.split(/\s+/).includes('active') ? m : `class="${cls} active"`)
                    : tag.replace(/<a\b/i, '<a class="active"')
            );
            headerHtml = beforeNav + navPart;
        }
    }

    let out = html.replace(
        /<!--\s*SHARED:HEADER:START\s*-->[\s\S]*?<!--\s*SHARED:HEADER:END\s*-->/,
        () => headerHtml
    );
    out = out.replace(
        /<!--\s*SHARED:FOOTER:START\s*-->[\s\S]*?<!--\s*SHARED:FOOTER:END\s*-->/,
        () => components.footer
    );
    return out;
}

app.get('/.well-known/mcp/server-card.json', (req, res) => {
    setMcpCorsHeaders(res);
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=60');
    res.type('application/json; charset=utf-8').json(getServerCard());
});

app.all('/mcp', express.json({ limit: '1mb' }), (req, res) => {
    return handleMcpRequest(req, res, __dirname);
});

app.get('/index.md', (req, res) => {
    try {
        const treksData = loadTreksData(__dirname);
        res.setHeader('Link', LINK_HEADER_VALUE);
        res.vary('Accept');
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
        return res.type('text/markdown; charset=utf-8').send(getHomepageMarkdown(treksData));
    } catch (err) {
        console.error('Homepage Markdown Error:', err);
        return res.status(500).type('text/plain').send('Error generating Markdown representation.');
    }
});

app.get('/khaliya-top.md', (req, res) => {
    try {
        const treksData = loadTreksData(__dirname);
        res.setHeader('Link', KHALIYA_TOP_LINK_HEADER);
        res.vary('Accept');
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
        return res.type('text/markdown; charset=utf-8').send(getKhaliyaTopMarkdown(treksData));
    } catch (err) {
        console.error('Khaliya Top Markdown Error:', err);
        return res.status(500).type('text/plain').send('Error generating Markdown representation.');
    }
});

app.get('/khaliya-top', (req, res, next) => {
    res.setHeader('Link', KHALIYA_TOP_LINK_HEADER);
    res.vary('Accept');
    if (acceptsMarkdown(req)) {
        try {
            const treksData = loadTreksData(__dirname);
            res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
            return res.type('text/markdown; charset=utf-8').send(getKhaliyaTopMarkdown(treksData));
        } catch (err) {
            console.error('Khaliya Top Markdown Negotiation Error:', err);
        }
    }
    return next();
});

app.get('/darma-valley.md', (req, res) => {
    try {
        const treksData = loadTreksData(__dirname);
        res.setHeader('Link', DARMA_VALLEY_LINK_HEADER);
        res.vary('Accept');
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
        return res.type('text/markdown; charset=utf-8').send(getDarmaValleyMarkdown(treksData));
    } catch (err) {
        console.error('Darma Valley Markdown Error:', err);
        return res.status(500).type('text/plain').send('Error generating Markdown representation.');
    }
});

app.get('/darma-valley', (req, res, next) => {
    res.setHeader('Link', DARMA_VALLEY_LINK_HEADER);
    res.vary('Accept');
    if (acceptsMarkdown(req)) {
        try {
            const treksData = loadTreksData(__dirname);
            res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
            return res.type('text/markdown; charset=utf-8').send(getDarmaValleyMarkdown(treksData));
        } catch (err) {
            console.error('Darma Valley Markdown Negotiation Error:', err);
        }
    }
    return next();
});

app.get('/adi-kailash.md', (req, res) => {
    try {
        const treksData = loadTreksData(__dirname);
        res.setHeader('Link', ADI_KAILASH_LINK_HEADER);
        res.vary('Accept');
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
        return res.type('text/markdown; charset=utf-8').send(getAdiKailashMarkdown(treksData));
    } catch (err) {
        console.error('Adi Kailash Markdown Error:', err);
        return res.status(500).type('text/plain').send('Error generating Markdown representation.');
    }
});

app.get('/adi-kailash', (req, res, next) => {
    res.setHeader('Link', ADI_KAILASH_LINK_HEADER);
    res.vary('Accept');
    if (acceptsMarkdown(req)) {
        try {
            const treksData = loadTreksData(__dirname);
            res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
            return res.type('text/markdown; charset=utf-8').send(getAdiKailashMarkdown(treksData));
        } catch (err) {
            console.error('Adi Kailash Markdown Negotiation Error:', err);
        }
    }
    return next();
});

// 1. SSR Route for Homepage (/)
app.get('/', async (req, res) => {
    res.setHeader('Link', LINK_HEADER_VALUE);
    res.vary('Accept');
    try {
        // Set Vercel Edge CDN Revalidation Header (revalidate: 60 seconds)
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=59');
        if (acceptsMarkdown(req)) {
            const treksData = loadTreksData(__dirname);
            return res.type('text/markdown; charset=utf-8').send(getHomepageMarkdown(treksData));
        }

        let dbBlogs = [];
        if (supabase) {
            const { data } = await supabase
                .from('blogs')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(5);
            if (data && data.length > 0) dbBlogs = data;
        }

        const blogsHtml = renderBlogsHtml(dbBlogs);

        // Load index.html template and inject blogs
        let indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

        const replacement = `<!-- Blogs Section -->
    <section id="homepage-blogs" class="section-padding" style="background-color: var(--color-bg-card); overflow: hidden;">
        <div class="container blog-section-container">
            <div class="section-header text-center">
                <span class="section-subtitle">Our Travel Diaries</span>
                <h2 class="section-title">Himalayan Legends & Insights</h2>
                <p class="section-desc">Stories, guidelines, and cultural experiences straight from our guides trekking across the Kumaon borderlands.</p>
            </div>
            
            <div class="blog-carousel-wrapper">
                <button class="carousel-control prev" aria-label="Previous Slide"><i class="fa-solid fa-chevron-left"></i></button>
                <div class="blog-carousel-container">
                    <div class="blog-carousel-track">
                        ${blogsHtml}
                    </div>
                </div>
                <button class="carousel-control next" aria-label="Next Slide"><i class="fa-solid fa-chevron-right"></i></button>
            </div>
        </div>
    </section>`;

        // Replace with regex to handle different OS line endings safely
        indexHtml = indexHtml.replace(/<!-- Blogs Section -->\s*<section id="homepage-blogs"[^>]*>[\s\S]*?<\/section>/i, replacement);
        const latestContent = computeLatestContentTimestamp(
            __dirname,
            dbBlogs.map((b) => b.updated_at || b.date_modified || b.created_at).filter(Boolean)
        );
        indexHtml = indexHtml
            .replace(
                /(<meta\b[^>]*\bproperty=["']article:modified_time["'][^>]*\bcontent=["'])[^"']*(["'][^>]*>)/i,
                `$1${latestContent.iso}$2`
            )
            .replace(
                /("@type"\s*:\s*"WebPage"[\s\S]*?"dateModified"\s*:\s*")[^"]*(")/,
                `$1${latestContent.iso}$2`
            );
        indexHtml = applySharedLayout(indexHtml, '/');

        res.send(indexHtml);
    } catch (err) {
        console.error('SSR Homepage Error:', err);
        res.sendFile(path.join(__dirname, 'index.html'));
    }
});

// 2. SSR Route for Blogs List (/blogs)
app.get('/blogs', async (req, res) => {
    try {
        let dbBlogs = [];
        if (supabase) {
            const { data } = await supabase
                .from('blogs')
                .select('*')
                .order('created_at', { ascending: false });
            if (data && data.length > 0) dbBlogs = data;
        }

        const blogsHtml = renderBlogsHtml(dbBlogs);

        // Load blogs.html template and inject blogs grid
        let blogsTemplateHtml = fs.readFileSync(path.join(__dirname, 'blogs.html'), 'utf8');
        if (blogsTemplateHtml.includes('{{BLOGS_GRID}}')) {
            blogsTemplateHtml = blogsTemplateHtml.replace('{{BLOGS_GRID}}', blogsHtml);
        } else {
            blogsTemplateHtml = blogsTemplateHtml.replace(/(<div class="blog-grid" id="blogs-grid-container">)[\s\S]*?(<\/div>\s*<!-- No Results Message -->)/i, `$1\n${blogsHtml}\n            $2`);
        }
        blogsTemplateHtml = applySharedLayout(blogsTemplateHtml, '/blogs');

        res.send(blogsTemplateHtml);
    } catch (err) {
        console.error('SSR Blogs List Page Error:', err);
        res.sendFile(path.join(__dirname, 'blogs.html'));
    }
});

// 3. SSR Route for individual Blog Articles (/blog/:slug and /blog/:slug.md)
app.get('/blog/:slug', async (req, res) => {
    const rawSlug = String(req.params.slug || '');
    const isMarkdownRequest = rawSlug.toLowerCase().endsWith('.md');
    const cleanSlug = sanitizeSlugStrict(isMarkdownRequest ? rawSlug.slice(0, -3) : rawSlug);
    if (!cleanSlug || rawSlug.includes('..') || rawSlug.includes('/') || rawSlug.includes('\\')) {
        return res.status(404).send('<h1>404 - Article Not Found</h1><p>The travel diary you are looking for does not exist.</p><a href="/blogs">Go back to Blogs</a>');
    }

    // Redirect legacy long slug or file names to clean optimized slug
    const legacySlugs = {
        'due-to-china-denying-clearance-for-the-lipulekh-crossing-28-indian-businessmen-were-forced-to-return': 'china-denies-lipulekh-clearance-indian-traders-return',
        'ndia-tibet-border-trade-through-lipulekh-pass-finally-resumes-on-august-1-2026-after-a-seven-year-pause-heres-what-changed-since-traders-were-turned-back-in-july': 'india-tibet-border-trade-lipulekh-pass-resumes-august-2026',
        'inner-line-permit-adi-kailash-2026-guide': 'inner-line-permit-adi-kailash-2026-step-by-step',
        'adi-kailash-vs-mount-kailash-comparison-cost-difficulty-permits': 'adi-kailash-vs-kailash-mansarovar-real-difference',
        'adi-kailash-parikrama-run-2026-oct-2425-uttarakhands-high-altitude-ultra-marathon-guide': 'adi-kailash-parikrama-run-2-0-winners-results-gunji',
        'adi-kailash-ilp-suspended-oct-19-to-26-2026-for-parikrama-run': 'adi-kailash-parikrama-run-2-0-winners-results-gunji',
        'is-adi-kailash-yatra-safe-for-senior-citizens-guide': 'adi-kailash-yatra-complete-guide-2026',
        'adi-kailash-yatra-difficulty-level-can-beginners-do-it': 'adi-kailash-yatra-complete-guide-2026',
        'adi-kailash-packing-list-essential-guide-for-yatris': 'adi-kailash-yatra-complete-guide-2026',
        '5-things-you-need-to-do-before-planning-a-trip-to-adi-kailash': 'adi-kailash-yatra-complete-guide-2026',
        'adi-kailash-yatra-for-solo-female-travellers-safety-guide': 'adi-kailash-yatra-complete-guide-2026',
        'is-adi-kailash-yatra-closed-right-now-reopening-date-why-travellers-get-stuck-at-dharchula': 'adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates',
        'how-to-reach-pithoragarh': 'how-to-reach-adi-kailash-from-delhi-kathgodam-pithoragarh-route-map',
        'how-to-reach-pithoragarh-from-delhi-dehradun-2026-flight-update': 'how-to-reach-adi-kailash-from-delhi-kathgodam-pithoragarh-route-map'
    };

    const targetSlug = legacySlugs[cleanSlug] || cleanSlug;
    const slug = targetSlug;
    if (legacySlugs[cleanSlug] || rawSlug.toLowerCase().endsWith('.html')) {
        return res.redirect(301, `/blog/${targetSlug}${isMarkdownRequest ? '.md' : ''}`);
    }

    const blogCanonicalUrl = `https://rudraanshyatra.com/blog/${targetSlug}`;
    const blogLinkHeader = buildLinkHeader(`/blog/${targetSlug}.md`);
    const sendStaticOrMarkdown = (filePath) => {
        res.setHeader('Link', blogLinkHeader);
        res.vary('Accept');
        if (isMarkdownRequest || acceptsMarkdown(req)) {
            const rawHtml = fs.readFileSync(filePath, 'utf8');
            res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
            return res.type('text/markdown; charset=utf-8').send(htmlToBlogMarkdown(rawHtml, blogCanonicalUrl));
        }
        return res.sendFile(filePath);
    };

    try {
        // Prefer curated static ./blog/<slug>.html when present so live traffic reflects audited repo files
        const blogRootDir = path.resolve(__dirname, 'blog');
        const staticFilePath = path.resolve(blogRootDir, `${targetSlug}.html`);
        if (staticFilePath.startsWith(blogRootDir + path.sep) && fs.existsSync(staticFilePath)) {
            return sendStaticOrMarkdown(staticFilePath);
        }

        let blog = null;
        let adjacentBlogsHtml = '';

        if (supabase) {
            // Fetch from database by targetSlug
            const { data, error } = await supabase
                .from('blogs')
                .select('*')
                .eq('slug', targetSlug)
                .single();
            if (data && !error) {
                blog = data;
            }

            if (blog) {
                // Fetch all blogs to calculate adjacency
                const { data: allBlogs } = await supabase
                    .from('blogs')
                    .select('id, title, slug, image_url, author, created_at')
                    .order('created_at', { ascending: false });

                if (allBlogs && allBlogs.length > 1) {
                    const currentIndex = allBlogs.findIndex(b => b.slug === targetSlug);
                    const N = allBlogs.length;
                    const adjacentBlogs = [];

                    // Get next article (wrap around if at the end)
                    const nextIndex = (currentIndex + 1) % N;
                    if (nextIndex !== currentIndex && nextIndex >= 0) {
                        adjacentBlogs.push(allBlogs[nextIndex]);
                    }

                    // Get previous article (wrap around if at the beginning)
                    const prevIndex = (currentIndex - 1 + N) % N;
                    if (prevIndex !== currentIndex && prevIndex >= 0 && !adjacentBlogs.includes(allBlogs[prevIndex])) {
                        adjacentBlogs.push(allBlogs[prevIndex]);
                    }

                    // Get next-next article if we have enough and want 3
                    const nextNextIndex = (currentIndex + 2) % N;
                    if (nextNextIndex !== currentIndex && nextNextIndex !== prevIndex && nextNextIndex !== nextIndex && nextNextIndex >= 0 && !adjacentBlogs.includes(allBlogs[nextNextIndex])) {
                        adjacentBlogs.push(allBlogs[nextNextIndex]);
                    }

                    // Render adjacent blogs HTML matching the sidebar link format (HTML-escaped to block XSS)
                    adjacentBlogsHtml = adjacentBlogs.map(ab => {
                        const rawAbImg = ab.image_url ? (ab.image_url.startsWith('http') || ab.image_url.startsWith('/') ? ab.image_url : '/' + ab.image_url) : '/assets/images/adi-kailash-hero.webp';
                        const abImg = sanitizeImageUrl(rawAbImg, '/assets/images/adi-kailash-hero.webp');
                        const abSlug = sanitizeSlugStrict(ab.slug);
                        const abTitle = escapeHtml(ab.title || '');
                        const abAuthor = escapeHtml(ab.author || 'Dheerendra Rautela');
                        return `
                    <li class="sidebar-link-item">
                        <img class="sidebar-link-img" src="${abImg}" alt="${abTitle} - Kumaon Himalayan Travel Diary" width="60" height="45" loading="lazy" decoding="async" onerror="this.src='/assets/images/adi-kailash-hero.webp'">
                        <div class="sidebar-link-text">
                            <a href="/blog/${abSlug}" class="sidebar-link-name">${abTitle}</a>
                            <span class="sidebar-link-price">By ${abAuthor}</span>
                        </div>
                    </li>`;
                    }).join('\n');
                }
            }
        }

        if (!blog) {
            // Safe static blog HTML resolution strictly inside ./blog/*.html (blocks path traversal to .env / parent dirs)
            const blogRootDir = path.resolve(__dirname, 'blog');
            const staticFilePath = path.resolve(blogRootDir, `${cleanSlug}.html`);
            if (staticFilePath.startsWith(blogRootDir + path.sep) && fs.existsSync(staticFilePath)) {
                return sendStaticOrMarkdown(staticFilePath);
            }
            return res.status(404).send('<h1>404 - Article Not Found</h1><p>The travel diary you are looking for does not exist.</p><a href="/blogs">Go back to Blogs</a>');
        }

        // Render Paragraphs (sanitize stored HTML to strip unsafe executable tags/handlers)
        // Task 1.2: Detect FAQ JSON blocks & wrap as valid <script> JSON-LD (fixes broken schema)
        const paragraphsHtml = (function renderContent(rawContent) {
            let safeRawContent = sanitizeBlogHtml(rawContent || '');

            // If full article/page markup was pasted into DB content, unwrap cleanly to the inner article body
            const bodyMarkerMatch = safeRawContent.match(/<div\b[^>]*class=["'][^"']*\bblog-detail-body\b[^"']*["'][^>]*>/i);
            if (bodyMarkerMatch) {
                safeRawContent = safeRawContent.slice(bodyMarkerMatch.index + bodyMarkerMatch[0].length);
                const endCutIdx = safeRawContent.search(/(?:<!--\s*\/blog-detail-body\s*-->|<\/article>|<aside\b|<!--\s*SHARED:FOOTER:START\s*-->|<footer\b)/i);
                if (endCutIdx !== -1) {
                    safeRawContent = safeRawContent.slice(0, endCutIdx).replace(/\s*<\/div>\s*$/i, '');
                }
            }

            // Strip any stray outer layout chrome or duplicate headers/breadcrumbs/meta/hero wrappers
            safeRawContent = safeRawContent
                .replace(/<!--[\s\S]*?-->/g, '')
                .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, '')
                .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, '')
                .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, '')
                .replace(/<nav\b[^>]*class=["'][^"']*breadcrumbs-nav[^"']*["'][^>]*>[\s\S]*?<\/nav>/gi, '')
                .replace(/<div\b[^>]*class=["'][^"']*blog-detail-meta[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '')
                .replace(/<h1\b[^>]*class=["'][^"']*blog-detail-title[^"']*["'][^>]*>[\s\S]*?<\/h1>/gi, '')
                .replace(/<div\b[^>]*class=["'][^"']*blog-detail-img-wrap[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');

            // Collapse multi-line HTML tags so attributes on subsequent lines are never wrapped in <p class="blog-text">
            safeRawContent = safeRawContent.replace(
                /<((?:img|a|source|picture|div|span|p|h[1-6]|figure|figcaption|section|table|thead|tbody|tr|th|td|ul|ol|li|button|blockquote)\b[^>]*[\r\n][^>]*)>/gi,
                (_, inner) => `<${inner.replace(/\s+/g, ' ').trim()}>`
            );

            const formatInlineMd = (text) => String(text || '')
                .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
                .replace(/(^|[\s(>:"'])\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?=[\s.,;:!?<)'"]|$)/g, '$1<em>$2</em>');

            const isPipeRow = (s) => /^\|.*\|$/.test(s);
            const isPipeSep = (s) => /^\|(?:\s*:?---+:?\s*\|)+$/.test(s);

            const lines = safeRawContent.split('\n');
            const output = [];
            let inScriptBlock = false;
            let scriptBuffer = [];
            let inStyleBlock = false;
            let styleBuffer = [];

            for (let i = 0; i < lines.length; i++) {
                const trimmed = lines[i].trim();
                if (!trimmed) continue;

                // Handle <script> blocks (like JSON-LD schemas) cleanly
                if (!inScriptBlock && trimmed.includes('<script')) {
                    inScriptBlock = true;
                    scriptBuffer = [trimmed];
                    if (trimmed.includes('</script>')) {
                        output.push(scriptBuffer.join('\n'));
                        inScriptBlock = false;
                        scriptBuffer = [];
                    }
                    continue;
                }

                if (inScriptBlock) {
                    scriptBuffer.push(trimmed);
                    if (trimmed.includes('</script>')) {
                        output.push(scriptBuffer.join('\n'));
                        inScriptBlock = false;
                        scriptBuffer = [];
                    }
                    continue;
                }

                // Handle <style> blocks cleanly without wrapping CSS lines in <p>
                if (!inStyleBlock && trimmed.includes('<style')) {
                    inStyleBlock = true;
                    styleBuffer = [trimmed];
                    if (trimmed.includes('</style>')) {
                        output.push(styleBuffer.join('\n'));
                        inStyleBlock = false;
                        styleBuffer = [];
                    }
                    continue;
                }

                if (inStyleBlock) {
                    styleBuffer.push(trimmed);
                    if (trimmed.includes('</style>')) {
                        output.push(styleBuffer.join('\n'));
                        inStyleBlock = false;
                        styleBuffer = [];
                    }
                    continue;
                }

                // Markdown pipe tables -> responsive .ry-table
                if (isPipeRow(trimmed) && i + 1 < lines.length && isPipeSep(lines[i + 1].trim())) {
                    const parseCells = (row) => row.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => formatInlineMd(c.trim()));
                    const headers = parseCells(trimmed);
                    let j = i + 2;
                    const bodyRows = [];
                    while (j < lines.length && isPipeRow(lines[j].trim())) {
                        bodyRows.push(parseCells(lines[j].trim()));
                        j++;
                    }
                    let tbl = '<div class="ry-table-responsive-wrap"><table class="ry-table"><thead><tr>';
                    headers.forEach(h => { tbl += `<th>${h}</th>`; });
                    tbl += '</tr></thead><tbody>';
                    bodyRows.forEach(cols => {
                        tbl += '<tr>' + cols.map(c => `<td>${c}</td>`).join('') + '</tr>';
                    });
                    tbl += '</tbody></table></div>';
                    output.push(tbl);
                    i = j - 1;
                    continue;
                }

                // Markdown horizontal rules (--- / ***)
                if (/^(?:---|\*\*\*)$/.test(trimmed)) {
                    output.push('<hr class="ry-section-divider" style="border:0;border-top:1px solid rgba(23,35,43,0.12);margin:28px 0;">');
                    continue;
                }

                // Markdown headings (## / ### -> h2, ####+ -> h3)
                const mdH = trimmed.match(/^(#{2,6})\s+(.+)$/);
                if (mdH) {
                    const inner = formatInlineMd(mdH[2].trim());
                    if (mdH[1].length <= 3) {
                        output.push(`<h2 class="blog-heading">${inner}</h2>`);
                    } else {
                        output.push(`<h3 style="font-family:var(--font-serif);font-size:20px;font-weight:700;color:var(--color-primary);margin:22px 0 10px;line-height:1.35;">${inner}</h3>`);
                    }
                    continue;
                }

                // --- Numbered headings → <h2> ---
                if (/^\d+\.\s/.test(trimmed)) {
                    if (/^\d+\.\s+\*\*/.test(trimmed)) {
                        output.push(`<p class="blog-bullet">${formatInlineMd(trimmed)}</p>`);
                    } else {
                        output.push(`<h2 class="blog-heading">${formatInlineMd(trimmed)}</h2>`);
                    }
                    continue;
                }

                // Bullet points
                if (/^[*+\-]\s/.test(trimmed)) {
                    const bulletBody = trimmed.substring(2).replace(/^\*\s+/, '');
                    output.push(`<p class="blog-bullet">${formatInlineMd(bulletBody)}</p>`);
                    continue;
                }

                // Pass-through raw HTML tags (with Markdown inline cleanup on text tags)
                if (/^<[a-zA-Z0-9/]+/.test(trimmed) || trimmed.endsWith('/>')) {
                    if (/^<(?:p\b|h[1-6]\b|li\b|td\b|th\b)/i.test(trimmed) && (trimmed.includes('**') || /\*[A-Za-z0-9'\u2018\u2019]/.test(trimmed))) {
                        output.push(formatInlineMd(trimmed.replace(/(<p class="blog-bullet">)\s*\*\s+/, '$1')));
                    } else {
                        output.push(trimmed.replace(/(<p class="blog-bullet">)\s*\*\s+/, '$1'));
                    }
                    continue;
                }

                output.push(`<p class="blog-text">${formatInlineMd(trimmed)}</p>`);
            }
            return output.join('\n');
        })(blog.content);


        // Load blog.html template and replace placeholders
        let blogHtml = fs.readFileSync(path.join(__dirname, 'blog.html'), 'utf8');

        const dateStr = new Date(blog.created_at).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });

        // Set alt tags on dynamic images automatically
        const imageAlt = `${blog.title} Cover Photo - Rudraansh Yatra`;

        const plainTextContent = (blog.content || '')
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
            .replace(/<[^>]*>/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        const metaDescriptionVal = blog.meta_description || `${plainTextContent.substring(0, 155)}...`;

        const resolvedMainImg = blog.image_url ? (blog.image_url.startsWith('http') || blog.image_url.startsWith('/') ? blog.image_url : '/' + blog.image_url) : '/assets/images/adi-kailash-hero.webp';

        const ogImageUrl = resolvedMainImg.startsWith('http') ? resolvedMainImg : `https://rudraanshyatra.com${resolvedMainImg.startsWith('/') ? '' : '/'}${resolvedMainImg}`;

        // Each blog self-canonicalizes to its own URL for independent ranking
        const canonicalUrl = `https://rudraanshyatra.com/blog/${targetSlug}`;

        // Specific schema & CTA banner enhancements for high-performing blog posts
        let extraSchemas = '';
        let contentHtml = paragraphsHtml;
        let parikramaMetaOverride = null;

        // Apply modular SEO/AEO/GEO enhancement if configured for this slug
        const modularEnhancement = getBlogEnhancement(targetSlug, paragraphsHtml);
        if (modularEnhancement) {
            parikramaMetaOverride = modularEnhancement.meta;
            extraSchemas = modularEnhancement.schemas;
            contentHtml = modularEnhancement.contentHtml;
        }

        // Auto-wrap any unwrapped <table> in blog content with responsive scroll container
        contentHtml = contentHtml.replace(/<table([\s\S]*?)<\/table>/gi, (match) => {
            if (match.includes('ry-table-responsive-wrap') || match.includes('ry-pth-table-wrap') || match.includes('ry-table-wrap') || match.includes('ry-schedule-table-wrap')) return match;
            return `<div class="ry-table-responsive-wrap">${match}</div>`;
        });

        // Safeguard: Deduplicate author-bio-box so master blog.html template never renders duplicate cards
        contentHtml = contentHtml.replace(/<!--[\s\S]*?Author Bio Box[\s\S]*?-->\s*<div class="author-bio-box"[\s\S]*?<\/div>\s*<\/div>/gi, '');
        contentHtml = contentHtml.replace(/<div class="author-bio-box"[\s\S]*?<\/div>\s*<\/div>/gi, '');
        contentHtml = contentHtml.replace(/<\/div>\s*$/i, (m) => {
            const opens = (contentHtml.match(/<div\b/gi) || []).length;
            const closes = (contentHtml.match(/<\/div>/gi) || []).length;
            return closes > opens ? '' : m;
        });

        // ── SEO for Kailash Mansarovar final batch blog (handled by blog-enhancers.js) ──
        if (false && slug === 'kailash-mansarovar-yatra-2026-tilak-mala-welcome-44-yatris-tanakpur') {
            parikramaMetaOverride = {
                title: 'Kailash Mansarovar Yatra 2026: Final Batch via Lipulekh Pass Welcomed at Tanakpur',
                desc: 'The 10th and final batch of 44 pilgrims for the Kailash Mansarovar Yatra 2026 via Lipulekh Pass received a traditional Kumaoni welcome at Tanakpur TRC.',
                dateModified: '2026-08-13T12:00:00+05:30'
            };

            extraSchemas = `
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": [
        {
          "@type": "Question",
          "name": "Which was the final batch for Kailash Mansarovar Yatra 2026 via Lipulekh Pass?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "The 10th batch comprising 44 pilgrims (28 male, 16 female) from 12 Indian states was the final batch of the 2026 season via Lipulekh Pass."
          }
        },
        {
          "@type": "Question",
          "name": "How many total pilgrims completed the Kailash Mansarovar Yatra via Lipulekh in 2026?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "A total of 468 pilgrims across 10 batches completed the pilgrimage via Tanakpur-Pithoragarh-Lipulekh Pass in 2026, doubling from 237 pilgrims in 2025."
          }
        },
        {
          "@type": "Question",
          "name": "What is the altitude and location of Lipulekh Pass?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Lipulekh Pass is a high-altitude Himalayan mountain pass situated at an elevation of approximately 17,060 feet (5,200m) in Pithoragarh district, Uttarakhand, connecting India with Tibet Autonomous Region (China)."
          }
        },
        {
          "@type": "Question",
          "name": "How do I get an Inner Line Permit (ILP) for Adi Kailash and border yatras?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Inner Line Permits (ILP) are issued by the SDM Office in Dharchula/Pithoragarh. Registered local ground operators like Rudraansh Yatra facilitate all documentation, medical clearance, and police verification required for permit issuance."
          }
        }
      ]
    }
    </script>`;
        }

        // ── SEO for senior citizens blog is now handled by blog-enhancers.js ──
        if (false && slug === 'is-adi-kailash-yatra-safe-for-senior-citizens-guide') {
            parikramaMetaOverride = {
                title: 'Is Adi Kailash Yatra Safe for Senior Citizens? | 2026 Guide',
                desc: 'Can senior citizens do the Adi Kailash Yatra? Age limit, medical fitness certificate, AMS risks, best months (Sep–Oct), pony support & how we\'ve guided 70+ year olds to Jyolingkong at 4,750m.',
                dateModified: '2026-08-09T00:00:00+05:30'
            };

            extraSchemas = `
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": [
        {
          "@type": "Question",
          "name": "What is the age limit for the Adi Kailash Yatra for senior citizens?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "The general recommended age range is 10 to 65 years. However, senior citizens up to 70–75 years can safely join the Adi Kailash Yatra if they are in good health, have normal medical test reports (BP, ECG, blood sugar), and receive a high-altitude fitness clearance certificate from a government doctor. A medical fitness certificate is mandatory for the Inner Line Permit."
          }
        },
        {
          "@type": "Question",
          "name": "Is there walking or trekking required for senior citizens on the Adi Kailash Yatra?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "No strenuous trekking is required. BRO roads now reach directly to the viewpoints, so senior citizens travel in 4x4 vehicles (Mahindra Boleros) all the way to Jyolingkong for Adi Kailash and Nabhidhang for Om Parvat. Only short walks of 100–300 metres on flat terrain are needed to reach the temples. Local ponies are also available at both viewpoints for additional support."
          }
        },
        {
          "@type": "Question",
          "name": "Can senior citizens with diabetes or high blood pressure do the Adi Kailash Yatra?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Yes, senior citizens with well-managed diabetes or high blood pressure can successfully complete the Adi Kailash Yatra. They must carry regular medicines, monitor blood pressure throughout the journey, stay well-hydrated, and avoid sudden physical exertion. A medical fitness certificate is required from a government doctor before the Inner Line Permit is issued."
          }
        },
        {
          "@type": "Question",
          "name": "Which is the best month for senior citizens to do the Adi Kailash Yatra?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "May to June and September to October are the best months for senior citizens. The weather is pleasant during the day, skies are clear, and road conditions in the Byas Valley are stable. July and August must be completely avoided due to monsoon rains, which cause landslides and road blockages along the Dharchula-Gunji route."
          }
        },
        {
          "@type": "Question",
          "name": "What happens if an elderly pilgrim suffers breathing difficulties or AMS on the Adi Kailash route?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "In case of low oxygen or AMS (Acute Mountain Sickness), Rudraansh Yatra immediately administers portable oxygen, checks oxygen saturation with an oximeter, and evacuates the pilgrim to the nearest ITBP military medical camp or to a lower altitude like Dharchula. All our 4x4 vehicles carry portable oxygen cylinders and first aid kits. Our guides are native Vyas Valley residents trained in altitude emergency management."
          }
        }
      ]
    }
    </script>`;

            const seniorCTABanner = `
<style>
.ry-snr-banner { background: linear-gradient(135deg, #0c1a0c 0%, #1a2e1a 100%); border: 2px solid #22c55e; border-radius: 14px; padding: 22px 24px; margin: 0 0 24px 0; color: #ffffff; box-shadow: 0 10px 30px rgba(0,0,0,0.4); }
.ry-snr-banner-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
.ry-snr-banner-title { color: #86efac; font-size: 18px; font-weight: 700; line-height: 1.3; }
.ry-snr-banner-desc { font-size: 14.5px; line-height: 1.65; color: #dcfce7; margin-bottom: 14px; }
.ry-snr-badge { background: rgba(34,197,94,0.1); border-left: 3px solid #22c55e; padding: 10px 14px; border-radius: 4px; margin-bottom: 16px; font-size: 13.5px; color: #bbf7d0; }
.ry-snr-btn-row { display: flex; gap: 10px; flex-wrap: wrap; }
.ry-snr-btn { padding: 11px 20px; border-radius: 8px; text-decoration: none; font-weight: 700; font-size: 13.5px; display: inline-flex; align-items: center; gap: 8px; }
.ry-snr-btn.wa { background: #22c55e; color: #fff; box-shadow: 0 4px 14px rgba(34,197,94,0.35); }
.ry-snr-btn.pk { background: #d4af37; color: #0f172a; box-shadow: 0 4px 14px rgba(212,175,55,0.35); }
.ry-snr-nav { background: rgba(15,23,42,0.5); border: 1px solid rgba(212,175,55,0.25); border-radius: 10px; padding: 14px 16px; margin-bottom: 28px; font-size: 13.5px; color: #cbd5e1; }
.ry-snr-nav strong { color: #fbbf24; display: block; margin-bottom: 8px; }
.ry-snr-nav-pills { display: flex; flex-wrap: wrap; gap: 7px; }
.ry-snr-nav-pill { color: #93c5fd; text-decoration: none; background: rgba(147,197,253,0.1); padding: 4px 10px; border-radius: 20px; border: 1px solid rgba(147,197,253,0.2); white-space: nowrap; }
.ry-snr-bottom { background: #0f172a; border: 2px dashed rgba(212,175,55,0.5); border-radius: 12px; padding: 20px 22px; margin: 32px 0 8px 0; color: #ffffff; }
.ry-snr-bottom-title { font-size: 15px; font-weight: 700; color: #fbbf24; margin-bottom: 8px; }
.ry-snr-bottom-desc { font-size: 14px; color: #e2e8f0; line-height: 1.6; margin-bottom: 14px; }
.ry-snr-bottom-btn-row { display: flex; gap: 10px; flex-wrap: wrap; font-size: 13.5px; }
.ry-snr-bottom-btn { padding: 9px 18px; border-radius: 6px; text-decoration: none; font-weight: 700; display: inline-flex; align-items: center; gap: 7px; }
.ry-snr-bottom-btn.wa { background: #22c55e; color: #fff; }
.ry-snr-bottom-btn.call { background: transparent; border: 1.5px solid #d4af37; color: #d4af37; }
.ry-snr-also { margin-top: 14px; font-size: 13px; color: #94a3b8; }
.ry-snr-also a { color: #93c5fd; }
@media (max-width: 680px) {
  .ry-snr-banner { padding: 16px 14px; border-radius: 10px; margin-bottom: 20px; }
  .ry-snr-banner-title { font-size: 15px; }
  .ry-snr-banner-desc { font-size: 13.5px; margin-bottom: 12px; }
  .ry-snr-badge { padding: 8px 10px; font-size: 12px; margin-bottom: 12px; }
  .ry-snr-btn { font-size: 13px; padding: 10px 14px; width: 100%; justify-content: center; box-sizing: border-box; }
  .ry-snr-btn-row { flex-direction: column; gap: 8px; }
  .ry-snr-nav { padding: 12px 12px; }
  .ry-snr-nav-pill { font-size: 12px; padding: 3px 8px; }
  .ry-snr-bottom { padding: 16px 14px; border-radius: 10px; }
  .ry-snr-bottom-title { font-size: 14px; }
  .ry-snr-bottom-desc { font-size: 13px; margin-bottom: 10px; }
  .ry-snr-bottom-btn { font-size: 13px; padding: 10px 14px; width: 100%; justify-content: center; box-sizing: border-box; }
  .ry-snr-bottom-btn-row { flex-direction: column; gap: 8px; }
}
@media (max-width: 380px) {
  .ry-snr-banner { padding: 12px 10px; }
  .ry-snr-banner-title { font-size: 14px; }
  .ry-snr-btn { font-size: 12px; padding: 9px 10px; }
  .ry-snr-bottom-btn { font-size: 12px; padding: 9px 10px; }
}
</style>
<div class="ry-snr-banner">
    <div class="ry-snr-banner-head">
        <span style="font-size: 26px;">🙏</span>
        <strong class="ry-snr-banner-title">Planning Adi Kailash Yatra for an Elderly Family Member?</strong>
    </div>
    <p class="ry-snr-banner-desc">
        Rudraansh Yatra is a <strong>NIDHI-certified ground operator from Pithoragarh</strong> that has safely guided senior citizens aged 70+ to Jyolingkong at 4,750m. We carry <strong>portable oxygen cylinders</strong>, arrange pony support, and handle the <strong>Inner Line Permit & medical fitness certificate</strong> process for all yatris.
    </p>
    <div class="ry-snr-badge">
        🗓️ <strong>Best months for senior citizens:</strong> September 15 – October 31, 2026 (post-monsoon, stable roads, clear skies)
    </div>
    <div class="ry-snr-btn-row">
        <a href="https://wa.me/917617617651?text=Namaste!%20I%20want%20to%20plan%20the%20Adi%20Kailash%20Yatra%20for%20a%20senior%20citizen%20in%20my%20family.%20Please%20share%20details%20on%20safety%2C%20departure%20dates%20and%20ILP%20process." target="_blank" rel="noopener" class="ry-snr-btn wa">
            <i class="fa-brands fa-whatsapp" style="font-size: 17px;"></i> WhatsApp for Senior Citizen Yatra
        </a>
        <a href="/adi-kailash" class="ry-snr-btn pk">
            <i class="fa-solid fa-mountain" style="font-size: 14px;"></i> View Full Yatra Package
        </a>
    </div>
</div>

<div class="ry-snr-nav">
    <strong>📚 Essential Guides Before You Book</strong>
    <div class="ry-snr-nav-pills">
        <a href="/blog/inner-line-permit-adi-kailash-2026-guide" class="ry-snr-nav-pill">📋 ILP Permit Guide</a>
        <a href="/blog/adi-kailash-packing-list-essential-guide-for-yatris" class="ry-snr-nav-pill">🎒 Packing List</a>
        <a href="/blog/adi-kailash-yatra-difficulty-level-can-beginners-do-it" class="ry-snr-nav-pill">⛰️ Difficulty Level Guide</a>
        <a href="/blog/5-things-you-need-to-do-before-planning-a-trip-to-adi-kailash" class="ry-snr-nav-pill">✅ Pre-Trip Checklist</a>
        <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates" class="ry-snr-nav-pill">📅 2026 Yatra Status</a>
    </div>
</div>`;

            const seniorCtaBottom = `
<div class="ry-snr-bottom">
    <p class="ry-snr-bottom-title">💬 Have More Questions About Senior Citizen Safety?</p>
    <p class="ry-snr-bottom-desc">
        Our team at Rudraansh Yatra is based in <strong>Pithoragarh</strong> and has handled the complete yatra for elderly pilgrims — including medical fitness paperwork, oxygen support, and pony arrangements. Call us before you decide and we'll walk you through every step.
    </p>
    <div class="ry-snr-bottom-btn-row">
        <a href="https://wa.me/917617617651?text=Namaste!%20I%20have%20questions%20about%20the%20Adi%20Kailash%20Yatra%20for%20a%20senior%20citizen.%20Please%20advise%20on%20safety%2C%20medical%20fitness%20and%20ILP%20process." target="_blank" rel="noopener" class="ry-snr-bottom-btn wa">
            <i class="fa-brands fa-whatsapp"></i> Chat on WhatsApp
        </a>
        <a href="tel:+917617617651" class="ry-snr-bottom-btn call">
            <i class="fa-solid fa-phone"></i> Call +91 76176 17651
        </a>
    </div>
    <p class="ry-snr-also">Also read: <a href="/blog/adi-kailash-yatra-for-solo-female-travellers-safety-guide">Solo Female Travellers Safety Guide</a> · <a href="/blog/adi-kailash-yatra-difficulty-level-can-beginners-do-it">Difficulty Level: Can Beginners Do It?</a></p>
</div>`;

            const enrichedContent = paragraphsHtml
                .replace(/<!--EndFragment-->/g, '')
                .replace(/ class="font-claude-response-body[^"]*"/g, '')
                .replace(/ class="text-text-100[^"]*"/g, '')
                .replace(/ dir="ltr"/g, '')
                // Inline interlink: packing list (mention of medicines/packing)
                .replace(
                    /carry their regular medicines/,
                    'carry their regular medicines (see our <a href="/blog/adi-kailash-packing-list-essential-guide-for-yatris" style="color: #7c3aed; text-decoration: underline;">complete Adi Kailash packing list</a>)'
                )
                // Inline interlink: best months (Jul/Aug monsoon mention)
                .replace(
                    /July and August should be completely avoided/,
                    'July and August should be completely avoided (see <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates" style="color: #7c3aed; text-decoration: underline;">2026 monsoon closure & reopening update</a>)'
                )
                // Inline interlink: inner line permit (where NOT already linked)
                .replace(
                    /Inner Line Permit \(ILP\)\s*\(ILP\)/,
                    '<a href="/blog/inner-line-permit-adi-kailash-2026-guide" style="color: #7c3aed; text-decoration: underline;">Inner Line Permit (ILP)</a>'
                );

            contentHtml = seniorCTABanner + enrichedContent + seniorCtaBottom;
        }

        // ── SEO for "Is Adi Kailash Yatra Closed" blog ──
        if (slug === 'is-adi-kailash-yatra-closed-right-now-reopening-date-why-travellers-get-stuck-at-dharchula') {
            parikramaMetaOverride = {
                title: 'Is Adi Kailash Yatra Closed Right Now? Reopening Date 2026 & ILP Status',
                desc: 'Is the Adi Kailash Yatra open in 2026? Route reopened September 15 after monsoon closure. ILP permits from Dharchula SDM now being issued. Check current yatra status & avoid getting stuck at Dharchula.',
                dateModified: '2026-08-09T00:00:00+05:30'
            };

            extraSchemas = `
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": [
        {
          "@type": "Question",
          "name": "Is the Adi Kailash Yatra open right now in 2026?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "The Adi Kailash Yatra 2026 was suspended during the monsoon season and officially reopened around September 15, 2026. Always confirm current route status with a local ground operator or the SDM Office in Dharchula before travelling, as exact dates can shift year to year based on weather and road conditions."
          }
        },
        {
          "@type": "Question",
          "name": "Why does the Adi Kailash Yatra close temporarily every year?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "The Adi Kailash route passes through high-altitude border terrain in the Byas Valley near the Indo-Tibet border. Annual closures are related to monsoon conditions (typically June to mid-September), road maintenance along the Dharchula-Gunji route, and administrative review of the restricted border area by authorities."
          }
        },
        {
          "@type": "Question",
          "name": "Can I get an Inner Line Permit (ILP) when the Adi Kailash Yatra is closed?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "No. The SDM Office in Dharchula does not issue Inner Line Permits (ILP) for the Adi Kailash route during the closed season. This is why many travellers arrive at the SDM office and are turned away — always confirm yatra status before travelling to Dharchula."
          }
        },
        {
          "@type": "Question",
          "name": "What is the Adi Kailash Yatra reopening date for 2026?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "The Adi Kailash Yatra 2026 ILP reopening date has been officially revised to September 20, 2026 (updated from the earlier September 15 date by SDM Dharchula due to continued rainfall on the Tawaghat–Sobla route). Rudraansh Yatra tracks reopening announcements in real time from Pithoragarh and will confirm exact ground conditions before finalising any bookings."
          }
        },
        {
          "@type": "Question",
          "name": "What should I do if I have already booked travel and the Adi Kailash Yatra is still closed?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Contact a local ground operator in Pithoragarh immediately. They can help you adjust your itinerary, advise on the confirmed reopening date, or reschedule your permits and transport. A locally-based operator like Rudraansh Yatra tracks daily ground updates and can often find solutions that Delhi-based agents cannot."
          }
        }
      ]
    }
    </script>`;

            const closedYatraCTA = `
<style>
.ry-cld-banner { background: linear-gradient(135deg, #1a0505 0%, #2d0a0a 100%); border: 2px solid #ef4444; border-radius: 14px; padding: 20px 24px; margin: 0 0 24px 0; color: #ffffff; }
.ry-cld-banner-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; flex-wrap: wrap; }
.ry-cld-banner-title { color: #fca5a5; font-size: 17px; font-weight: 700; }
.ry-cld-banner-desc { font-size: 14px; color: #fecaca; line-height: 1.6; margin-bottom: 14px; }
.ry-cld-btn-row { display: flex; gap: 10px; flex-wrap: wrap; }
.ry-cld-btn { padding: 10px 18px; border-radius: 8px; text-decoration: none; font-weight: 700; font-size: 13.5px; display: inline-flex; align-items: center; gap: 8px; }
.ry-cld-btn.wa { background: #22c55e; color: #fff; }
.ry-cld-btn.info { background: rgba(251,191,36,0.15); border: 1.5px solid #fbbf24; color: #fbbf24; }
.ry-cld-nav { background: rgba(15,23,42,0.5); border: 1px solid rgba(212,175,55,0.25); border-radius: 10px; padding: 14px 16px; margin-bottom: 28px; font-size: 13.5px; color: #cbd5e1; }
.ry-cld-nav strong { color: #fbbf24; display: block; margin-bottom: 8px; }
.ry-cld-nav-pills { display: flex; flex-wrap: wrap; gap: 7px; }
.ry-cld-nav-pill { color: #93c5fd; text-decoration: none; background: rgba(147,197,253,0.1); padding: 4px 10px; border-radius: 20px; border: 1px solid rgba(147,197,253,0.2); white-space: nowrap; }
.ry-cld-bottom { background: #0f172a; border: 2px dashed rgba(212,175,55,0.5); border-radius: 12px; padding: 20px 22px; margin: 32px 0 8px 0; color: #ffffff; }
.ry-cld-bottom-title { font-size: 15px; font-weight: 700; color: #fbbf24; margin-bottom: 8px; }
.ry-cld-bottom-desc { font-size: 14px; color: #e2e8f0; line-height: 1.6; margin-bottom: 14px; }
.ry-cld-bottom-btn-row { display: flex; gap: 10px; flex-wrap: wrap; font-size: 13.5px; }
.ry-cld-bottom-btn { padding: 9px 18px; border-radius: 6px; text-decoration: none; font-weight: 700; display: inline-flex; align-items: center; gap: 7px; }
.ry-cld-bottom-btn.wa { background: #22c55e; color: #fff; }
.ry-cld-bottom-btn.call { background: transparent; border: 1.5px solid #d4af37; color: #d4af37; }
.ry-cld-also { margin-top: 14px; font-size: 13px; color: #94a3b8; }
.ry-cld-also a { color: #93c5fd; }
@media (max-width: 680px) {
  .ry-cld-banner { padding: 16px 14px; border-radius: 10px; margin-bottom: 20px; }
  .ry-cld-banner-title { font-size: 15px; }
  .ry-cld-banner-desc { font-size: 13px; margin-bottom: 12px; }
  .ry-cld-btn { font-size: 13px; padding: 10px 14px; width: 100%; justify-content: center; box-sizing: border-box; }
  .ry-cld-btn-row { flex-direction: column; gap: 8px; }
  .ry-cld-nav { padding: 12px 12px; }
  .ry-cld-nav-pill { font-size: 12px; padding: 3px 8px; }
  .ry-cld-bottom { padding: 16px 14px; border-radius: 10px; }
  .ry-cld-bottom-title { font-size: 14px; }
  .ry-cld-bottom-desc { font-size: 13px; margin-bottom: 10px; }
  .ry-cld-bottom-btn { font-size: 13px; padding: 10px 14px; width: 100%; justify-content: center; box-sizing: border-box; }
  .ry-cld-bottom-btn-row { flex-direction: column; gap: 8px; }
}
@media (max-width: 380px) {
  .ry-cld-banner { padding: 12px 10px; }
  .ry-cld-banner-title { font-size: 14px; }
  .ry-cld-btn { font-size: 12px; padding: 9px 10px; }
  .ry-cld-bottom-btn { font-size: 12px; padding: 9px 10px; }
}
</style>
<div class="ry-cld-banner">
    <div class="ry-cld-banner-head">
        <span style="font-size: 22px;">⚠️</span>
        <strong class="ry-cld-banner-title">Adi Kailash Yatra 2026 — Current Status</strong>
    </div>
    <p class="ry-cld-banner-desc">
        The route was <strong style="color: #f87171;">suspended during monsoon season</strong> and ILP issuance has been officially revised to <strong style="color: #fbbf24;">September 20, 2026</strong> (updated from September 15 by SDM Dharchula). ILP permits from the Dharchula SDM Office will resume from that date. Always confirm with a local operator before setting out.
    </p>
    <div class="ry-cld-btn-row">
        <a href="https://wa.me/917617617651?text=Namaste!%20I%20want%20to%20confirm%20current%20Adi%20Kailash%20Yatra%20status%20and%20ILP%20issuance.%20Please%20share%20the%20latest%20update." target="_blank" rel="noopener" class="ry-cld-btn wa">
            <i class="fa-brands fa-whatsapp"></i> Check Live Status on WhatsApp
        </a>
        <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates" class="ry-cld-btn info">
            <i class="fa-solid fa-circle-info"></i> Full 2026 Status Update
        </a>
    </div>
</div>

<div class="ry-cld-nav">
    <strong>📚 Related Guides</strong>
    <div class="ry-cld-nav-pills">
        <a href="/blog/inner-line-permit-adi-kailash-2026-guide" class="ry-cld-nav-pill">📋 ILP Permit Step-by-Step Guide</a>
        <a href="/blog/5-things-you-need-to-do-before-planning-a-trip-to-adi-kailash" class="ry-cld-nav-pill">✅ Pre-Trip Checklist</a>
        <a href="/blog/adi-kailash-packing-list-essential-guide-for-yatris" class="ry-cld-nav-pill">🎒 Packing List Guide</a>
        <a href="/blog/adi-kailash-yatra-difficulty-level-can-beginners-do-it" class="ry-cld-nav-pill">⛰️ Difficulty Level</a>
        <a href="/adi-kailash" class="ry-cld-nav-pill">🏔️ View Tour Packages</a>
    </div>
</div>`;

            const closedYatraCtaBottom = `
<div class="ry-cld-bottom">
    <p class="ry-cld-bottom-title">📞 Confirm Yatra Status Before You Travel</p>
    <p class="ry-cld-bottom-desc">
        Rudraansh Yatra is based in <strong>Pithoragarh</strong> — we track Adi Kailash route status, SDM office ILP issuance dates, and Byas Valley road conditions daily. Call or WhatsApp before booking transport or taking leave — we'll tell you the ground reality, not what you want to hear.
    </p>
    <div class="ry-cld-bottom-btn-row">
        <a href="https://wa.me/917617617651?text=Namaste!%20Is%20the%20Adi%20Kailash%20Yatra%20open%20right%20now%3F%20Can%20I%20get%20an%20ILP%20from%20Dharchula%20SDM%20Office%20today%3F" target="_blank" rel="noopener" class="ry-cld-bottom-btn wa">
            <i class="fa-brands fa-whatsapp"></i> WhatsApp for Live Status
        </a>
        <a href="tel:+917617617651" class="ry-cld-bottom-btn call">
            <i class="fa-solid fa-phone"></i> Call +91 76176 17651
        </a>
    </div>
    <p class="ry-cld-also">Also read: <a href="/blog/adi-kailash-ilp-date-revised-to-september-20-2026-updated-from-sept-15">Official Sept 20 ILP Revision Notice</a> · <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates">Full 2026 Live Status Update</a> · <a href="/blog/adi-kailash-yatra-for-solo-female-travellers-safety-guide">Solo Female Travellers Safety Guide</a></p>
</div>`;

            const cleanedContent = paragraphsHtml
                .replace(/<p class="blog-text"><!--StartFragment--><h1[^>]*>.*?<\/h1><\/p>/gs, '')
                .replace(/<!--EndFragment-->/g, '')
                .replace(/ class="font-claude-response-body[^"]*"/g, '')
                .replace(/ class="text-text-100[^"]*"/g, '')
                .replace(/ dir="ltr"/g, '')
                .replace(/<h1[^>]*>.*?<\/h1>/gs, '')
                // Inline interlinks
                .replace(
                    /Inner Line Permit(?! \(ILP\) is mandatory)/,
                    '<a href="/blog/inner-line-permit-adi-kailash-2026-guide" style="color: #7c3aed; text-decoration: underline;">Inner Line Permit</a>'
                )
                .replace(
                    /permits and packing lists/,
                    '<a href="/blog/5-things-you-need-to-do-before-planning-a-trip-to-adi-kailash" style="color: #7c3aed; text-decoration: underline;">permits</a> and <a href="/blog/adi-kailash-packing-list-essential-guide-for-yatris" style="color: #7c3aed; text-decoration: underline;">packing lists</a>'
                )
                .replace(
                    /reach out to Rudraansh Yatra to confirm current route status/,
                    'reach out to Rudraansh Yatra to confirm current route status (see also: <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates" style="color: #7c3aed; text-decoration: underline;">full 2026 status update</a>)'
                );

            contentHtml = closedYatraCTA + cleanedContent + closedYatraCtaBottom;
        }

        // ── SEO for solo female travellers blog ──
        if (slug === 'adi-kailash-yatra-for-solo-female-travellers-safety-guide') {
            parikramaMetaOverride = {
                title: 'Adi Kailash Yatra for Solo Female Travellers | Safety Guide 2026',
                desc: 'Is Adi Kailash Yatra safe for women travelling alone? Honest safety guide: ITBP checkpoints, solo-friendly group departures, ILP permits, packing tips & accommodation for solo female travellers in Uttarakhand.',
                dateModified: '2026-08-08T00:00:00+05:30'
            };

            extraSchemas = `
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": [
        {
          "@type": "Question",
          "name": "Is the Adi Kailash Yatra safe for women travelling alone?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Yes, generally. The route runs through a monitored border security zone with ITBP checkpoints at multiple points between Dharchula and Gunji, which adds accountability. Every traveller's permit is checked and movement is logged. The main challenges are logistical — limited mobile network coverage beyond Dharchula and basic shared accommodation — rather than personal safety in the conventional sense."
          }
        },
        {
          "@type": "Question",
          "name": "Should solo female travellers join a group departure for Adi Kailash Yatra?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "It is strongly recommended. Group departures give solo travellers companionship and shared logistics (transport, meals, guide support) while still allowing them to travel independently of family or friends. Rudraansh Yatra offers group departures from Pithoragarh throughout the season."
          }
        },
        {
          "@type": "Question",
          "name": "Is mobile network available for solo women on the Adi Kailash route?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "No. Network becomes patchy or unavailable beyond Dharchula in several stretches of the Adi Kailash route. It is important to share your day-by-day itinerary and guide's contact number with a family member or friend before losing signal at Dharchula."
          }
        },
        {
          "@type": "Question",
          "name": "What kind of accommodation should solo women expect on the Adi Kailash Yatra?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Basic guesthouses with shared bathroom facilities in Gunji and Jyolingkong, most days. Comfort levels drop as you move deeper into Byas Valley. Rudraansh Yatra arranges female-only bathing facilities on select group departures — currently 30 September, 12 October, and 15 October 2026."
          }
        },
        {
          "@type": "Question",
          "name": "Does the Adi Kailash Yatra require an Inner Line Permit (ILP) for solo female travellers?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Yes, an Inner Line Permit (ILP) is mandatory for all travellers — male or female — heading to Gunji and beyond. It is issued by the SDM Office in Dharchula. Documents required include a valid government photo ID (Aadhaar/Passport) and a medical fitness certificate. Rudraansh Yatra assists with ILP documentation for all their bookings."
          }
        },
        {
          "@type": "Question",
          "name": "How do I choose a trustworthy operator for a solo Adi Kailash trip as a woman?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Look for a locally based, registered operator — MSME or NIDHI certification is a good indicator. Ask specific questions about guide experience with solo female travellers, confirm sleeping arrangements before booking, and ask whether there will be other women on your departure. A Pithoragarh-based operator who knows the guesthouse owners personally is far more reliable than a Delhi-based reseller."
          }
        }
      ]
    }
    </script>`;

            const soloCTABanner = `
<style>
.ry-slo-banner { background: linear-gradient(135deg, #1a0a2e 0%, #2d1b4e 100%); border: 2px solid #d4af37; border-radius: 14px; padding: 22px 24px; margin: 0 0 32px 0; color: #ffffff; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
.ry-slo-banner-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
.ry-slo-banner-title { color: #fbbf24; font-size: 18px; font-weight: 700; line-height: 1.3; }
.ry-slo-banner-desc { font-size: 14.5px; line-height: 1.65; color: #e2e8f0; margin-bottom: 14px; }
.ry-slo-badge { background: rgba(212,175,55,0.1); border-left: 3px solid #d4af37; padding: 10px 14px; border-radius: 4px; margin-bottom: 16px; font-size: 13.5px; color: #fde68a; }
.ry-slo-btn-row { display: flex; gap: 10px; flex-wrap: wrap; }
.ry-slo-btn { padding: 11px 20px; border-radius: 8px; text-decoration: none; font-weight: 700; font-size: 13.5px; display: inline-flex; align-items: center; gap: 8px; }
.ry-slo-btn.wa { background: #22c55e; color: #ffffff; box-shadow: 0 4px 14px rgba(34,197,94,0.35); }
.ry-slo-btn.pk { background: #d4af37; color: #0f172a; box-shadow: 0 4px 14px rgba(212,175,55,0.35); }
.ry-slo-nav { background: rgba(15,23,42,0.5); border: 1px solid rgba(212,175,55,0.25); border-radius: 10px; padding: 14px 16px; margin-bottom: 28px; font-size: 13.5px; color: #cbd5e1; }
.ry-slo-nav strong { color: #fbbf24; display: block; margin-bottom: 8px; }
.ry-slo-nav-pills { display: flex; flex-wrap: wrap; gap: 7px; }
.ry-slo-nav-pill { color: #93c5fd; text-decoration: none; background: rgba(147,197,253,0.1); padding: 4px 10px; border-radius: 20px; border: 1px solid rgba(147,197,253,0.2); white-space: nowrap; }
.ry-slo-bottom { background: #0f172a; border: 2px dashed rgba(212,175,55,0.5); border-radius: 12px; padding: 20px 22px; margin: 32px 0 8px 0; color: #ffffff; }
.ry-slo-bottom-title { font-size: 15px; font-weight: 700; color: #fbbf24; margin-bottom: 8px; }
.ry-slo-bottom-desc { font-size: 14px; color: #e2e8f0; line-height: 1.6; margin-bottom: 14px; }
.ry-slo-bottom-btn-row { display: flex; gap: 10px; flex-wrap: wrap; font-size: 13.5px; }
.ry-slo-bottom-btn { padding: 9px 18px; border-radius: 6px; text-decoration: none; font-weight: 700; display: inline-flex; align-items: center; gap: 7px; }
.ry-slo-bottom-btn.wa { background: #22c55e; color: #fff; }
.ry-slo-bottom-btn.call { background: transparent; border: 1.5px solid #d4af37; color: #d4af37; }
.ry-slo-also { margin-top: 14px; font-size: 13px; color: #94a3b8; }
.ry-slo-also a { color: #93c5fd; }
@media (max-width: 680px) {
  .ry-slo-banner { padding: 16px 14px; border-radius: 10px; margin-bottom: 20px; }
  .ry-slo-banner-title { font-size: 15px; }
  .ry-slo-banner-desc { font-size: 13.5px; margin-bottom: 12px; }
  .ry-slo-badge { padding: 8px 10px; font-size: 12px; margin-bottom: 12px; }
  .ry-slo-btn { font-size: 13px; padding: 10px 14px; width: 100%; justify-content: center; box-sizing: border-box; }
  .ry-slo-btn-row { flex-direction: column; gap: 8px; }
  .ry-slo-nav { padding: 12px 12px; }
  .ry-slo-nav-pill { font-size: 12px; padding: 3px 8px; }
  .ry-slo-bottom { padding: 16px 14px; border-radius: 10px; }
  .ry-slo-bottom-title { font-size: 14px; }
  .ry-slo-bottom-desc { font-size: 13px; margin-bottom: 10px; }
  .ry-slo-bottom-btn { font-size: 13px; padding: 10px 14px; width: 100%; justify-content: center; box-sizing: border-box; }
  .ry-slo-bottom-btn-row { flex-direction: column; gap: 8px; }
}
@media (max-width: 380px) {
  .ry-slo-banner { padding: 12px 10px; }
  .ry-slo-banner-title { font-size: 14px; }
  .ry-slo-btn { font-size: 12px; padding: 9px 10px; }
  .ry-slo-bottom-btn { font-size: 12px; padding: 9px 10px; }
}
</style>
<div class="ry-slo-banner">
    <div class="ry-slo-banner-head">
        <span style="font-size: 26px;">🏔️</span>
        <strong class="ry-slo-banner-title">Planning the Adi Kailash Yatra as a Solo Woman?</strong>
    </div>
    <p class="ry-slo-banner-desc">
        Rudraansh Yatra is a <strong>NIDHI-certified, Pithoragarh-based ground operator</strong> that has personally guided <strong>solo women travellers</strong> through the Adi Kailash route. We handle <strong>ILP permits</strong>, group departures with women-friendly facilities, and <strong>4×4 transfers from Dharchula to Gunji</strong>.
    </p>
    <div class="ry-slo-badge">
        🗓️ <strong>Female-friendly group departures with separate bathing facilities:</strong> 30 Sep · 12 Oct · 15 Oct 2026
    </div>
    <div class="ry-slo-btn-row">
        <a href="https://wa.me/917617617651?text=Namaste!%20I%20am%20a%20solo%20female%20traveller%20interested%20in%20the%20Adi%20Kailash%20Yatra.%20Can%20you%20share%20group%20departure%20dates%20and%20details%3F" target="_blank" rel="noopener" class="ry-slo-btn wa">
            <i class="fa-brands fa-whatsapp" style="font-size: 17px;"></i> WhatsApp for Group Dates
        </a>
        <a href="/adi-kailash" class="ry-slo-btn pk">
            <i class="fa-solid fa-mountain" style="font-size: 14px;"></i> View Full Yatra Package
        </a>
    </div>
</div>

<div class="ry-slo-nav">
    <strong>📚 Quick Navigation</strong>
    <div class="ry-slo-nav-pills">
        <a href="/blog/inner-line-permit-adi-kailash-2026-guide" class="ry-slo-nav-pill">📋 ILP Permit Guide</a>
        <a href="/blog/adi-kailash-packing-list-essential-guide-for-yatris" class="ry-slo-nav-pill">🎒 Packing List</a>
        <a href="/blog/adi-kailash-yatra-difficulty-level-can-beginners-do-it" class="ry-slo-nav-pill">⛰️ Difficulty Level</a>
        <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates" class="ry-slo-nav-pill">📅 2026 Yatra Status</a>
        <a href="/blog/5-things-you-need-to-do-before-planning-a-trip-to-adi-kailash" class="ry-slo-nav-pill">✅ Pre-Trip Checklist</a>
    </div>
</div>`;

            // Build enriched content with interlinking inside the article body
            const interlinkedContent = paragraphsHtml
                // Clean raw editor artifacts
                .replace(/<p class="blog-text"><!--StartFragment--><h1[^>]*>.*?<\/h1><\/p>/gs, '')
                .replace(/<!--EndFragment-->/g, '')
                .replace(/ class="font-claude-response-body[^"]*"/g, '')
                .replace(/ class="text-text-100[^"]*"/g, '')
                .replace(/ dir="ltr"/g, '')
                .replace(/<h1[^>]*>.*?<\/h1>/gs, '')
                // Inline interlinking: ILP
                .replace(
                    /Inner Line Permit(?!.*<a )/,
                    '<a href="/blog/inner-line-permit-adi-kailash-2026-guide" style="color: #7c3aed; text-decoration: underline;">Inner Line Permit</a>'
                )
                // Inline interlinking: packing
                .replace(
                    /carry a small door latch/,
                    'carry a small door latch (see our <a href="/blog/adi-kailash-packing-list-essential-guide-for-yatris" style="color: #7c3aed; text-decoration: underline;">complete Adi Kailash packing list</a>)'
                )
                // Inline interlinking: difficulty / beginners
                .replace(
                    /altitude symptoms just to keep pace/,
                    'altitude symptoms just to keep pace (read our <a href="/blog/adi-kailash-yatra-difficulty-level-can-beginners-do-it" style="color: #7c3aed; text-decoration: underline;">difficulty level guide</a>)'
                );

            const soloCtaBottom = `
<div class="ry-slo-bottom">
    <p class="ry-slo-bottom-title">💬 Still Have Questions?</p>
    <p class="ry-slo-bottom-desc">
        Call or WhatsApp <strong>Dheerendra Rautela</strong> at Rudraansh Yatra directly — we're based in Pithoragarh and answer every question honestly, including the ones you might feel awkward asking a city-based agent.
    </p>
    <div class="ry-slo-bottom-btn-row">
        <a href="https://wa.me/917617617651?text=Namaste!%20I%20am%20a%20solo%20female%20traveller%20planning%20Adi%20Kailash%20Yatra.%20Please%20guide%20me%20on%20group%20departures%20and%20ILP%20process." target="_blank" rel="noopener" class="ry-slo-bottom-btn wa">
            <i class="fa-brands fa-whatsapp"></i> Chat on WhatsApp
        </a>
        <a href="tel:+917617617651" class="ry-slo-bottom-btn call">
            <i class="fa-solid fa-phone"></i> Call +91 76176 17651
        </a>
    </div>
    <p class="ry-slo-also">Also read: <a href="/blog/is-adi-kailash-yatra-safe-for-senior-citizens-guide">Is Adi Kailash Yatra Safe for Senior Citizens?</a> · <a href="/blog/adi-kailash-yatra-2026-latest-status-monsoon-suspensions-reopening-updates">2026 Yatra Status & Reopening</a></p>
</div>`;

            contentHtml = soloCTABanner + interlinkedContent + soloCtaBottom;
        }


        // ── Build per-post OG/Twitter/canonical values ─────────────────────────
        // SEO/OG/Twitter title stay synced (`<title> == og:title == twitter:title`), while visible H1 & schema headline drop trailing brand suffix
        const ogTitle = parikramaMetaOverride
            ? parikramaMetaOverride.title
            : `${blog.title} | Rudraansh Yatra`;

        // DATE_MODIFIED: prefer enhancer dateModified, then blog.created_at
        const dateModified = (parikramaMetaOverride && parikramaMetaOverride.dateModified)
            ? parikramaMetaOverride.dateModified
            : blog.created_at;

        const effectiveMainImg = (parikramaMetaOverride && parikramaMetaOverride.ogImage)
            ? parikramaMetaOverride.ogImage
            : resolvedMainImg;
        const effectiveOgImageUrl = (parikramaMetaOverride && parikramaMetaOverride.ogImage)
            ? parikramaMetaOverride.ogImage
            : ogImageUrl;
        const effectiveOgWidth = (parikramaMetaOverride && parikramaMetaOverride.ogImageWidth)
            ? String(parikramaMetaOverride.ogImageWidth)
            : '1200';
        const effectiveOgHeight = (parikramaMetaOverride && parikramaMetaOverride.ogImageHeight)
            ? String(parikramaMetaOverride.ogImageHeight)
            : '675';
        const ogImageAlt = (parikramaMetaOverride && parikramaMetaOverride.ogImageAlt)
            ? parikramaMetaOverride.ogImageAlt
            : `${blog.title} — Rudraansh Yatra, Pithoragarh`;

        // Article section: use enhancer-specified or derive from slug
        const articleSection = (() => {
            if (targetSlug.includes('permit') || targetSlug.includes('ilp')) return 'Permits & Documentation';
            if (targetSlug.includes('packing') || targetSlug.includes('gear')) return 'Packing & Gear';
            if (targetSlug.includes('cost') || targetSlug.includes('budget') || targetSlug.includes('price')) return 'Cost & Budget';
            if (targetSlug.includes('best-time') || targetSlug.includes('season') || targetSlug.includes('weather')) return 'Travel Seasons';
            if (targetSlug.includes('difficulty') || targetSlug.includes('beginner')) return 'Travel Fitness';
            if (targetSlug.includes('senior') || targetSlug.includes('age')) return 'Senior Travel';
            if (targetSlug.includes('run') || targetSlug.includes('marathon') || targetSlug.includes('ultra')) return 'Adventure Sports';
            if (targetSlug.includes('status') || targetSlug.includes('suspension') || targetSlug.includes('update')) return 'Route Updates';
            if (targetSlug.includes('5-things') || targetSlug.includes('checklist') || targetSlug.includes('guide')) return 'Travel Guides & Checklists';
            if (targetSlug.includes('kailash') || targetSlug.includes('parvat') || targetSlug.includes('yatra')) return 'Pilgrimage Guides';
            return 'Himalayan Travel';
        })();

        // Article tag: derive primary keyword from slug
        const articleTag = (() => {
            if (targetSlug.includes('adi-kailash')) return 'Adi Kailash Yatra';
            if (targetSlug.includes('kailash-mansarovar')) return 'Kailash Mansarovar Yatra';
            if (targetSlug.includes('om-parvat')) return 'Om Parvat';
            if (targetSlug.includes('lipulekh')) return 'Lipulekh Pass';
            if (targetSlug.includes('khaliya')) return 'Khaliya Top Trek';
            if (targetSlug.includes('darma')) return 'Darma Valley';
            if (targetSlug.includes('panchachuli')) return 'Panchachuli Base Camp';
            return 'Kumaon Himalaya';
        })();

        // Generic template variable replacements
        const metaDescFinal = (parikramaMetaOverride && parikramaMetaOverride.desc) ? parikramaMetaOverride.desc : metaDescriptionVal;
        const finalBlogTitle = (parikramaMetaOverride && parikramaMetaOverride.h1)
            ? parikramaMetaOverride.h1
            : ((parikramaMetaOverride && parikramaMetaOverride.title)
                ? parikramaMetaOverride.title.replace(/\s*\|\s*Rudraansh Yatra$/i, '').trim()
                : blog.title);

        blogHtml = blogHtml
            .replace(/{{META_TITLE}}/g, escapeHtml(ogTitle))
            .replace(/{{OG_TITLE}}/g, escapeHtml(ogTitle))
            .replace(/{{META_DESC}}/g, escapeHtml(metaDescFinal))
            .replace(/{{CANONICAL_URL}}/g, escapeHtml(canonicalUrl))
            .replace(/{{OG_IMAGE}}/g, sanitizeImageUrl(effectiveOgImageUrl))
            .replace(/{{OG_IMAGE_WIDTH}}/g, escapeHtml(effectiveOgWidth))
            .replace(/{{OG_IMAGE_HEIGHT}}/g, escapeHtml(effectiveOgHeight))
            .replace(/{{OG_IMAGE_ALT}}/g, escapeHtml(ogImageAlt))
            .replace(/{{DATE_MODIFIED}}/g, escapeHtml(dateModified))
            .replace(/{{ARTICLE_SECTION}}/g, escapeHtml(articleSection))
            .replace(/{{ARTICLE_TAG}}/g, escapeHtml(articleTag))
            .replace(/{{TITLE}}/g, escapeHtml(finalBlogTitle))
            .replace(/{{AUTHOR}}/g, escapeHtml(blog.author || 'Dheerendra Rautela'))
            .replace(/{{DATE}}/g, escapeHtml(dateStr))
            .replace(/{{IMAGE}}/g, sanitizeImageUrl(effectiveMainImg))
            .replace(/{{IMAGE_ALT}}/g, escapeHtml(parikramaMetaOverride && parikramaMetaOverride.ogImageAlt ? parikramaMetaOverride.ogImageAlt : imageAlt))
            .replace(/{{CONTENT}}/g, contentHtml + extraSchemas)
            .replace(/{{ADJACENT_BLOGS}}/g, adjacentBlogsHtml)
            .replace(/{{SLUG}}/g, `/blog/${sanitizeSlugStrict(blog.slug || targetSlug)}`)
            .replace(/{{CREATED_AT}}/g, escapeHtml(blog.created_at));

        if (parikramaMetaOverride && parikramaMetaOverride.dateUpdatedLabel && parikramaMetaOverride.dateUpdatedAttr) {
            blogHtml = blogHtml.replace(
                /(<span><i class="fa-solid fa-calendar-days"><\/i> Published: <time class="published" datetime="[^"]*">[^<]*<\/time><\/span>)/,
                `$1 &nbsp;|&nbsp;\n                <span><i class="fa-solid fa-rotate"></i> Updated: <time class="updated" datetime="${escapeHtml(parikramaMetaOverride.dateUpdatedAttr)}">${escapeHtml(parikramaMetaOverride.dateUpdatedLabel)}</time></span>`
            );
        }

        // ── Apply parikrama-specific meta & H1 overrides AFTER generic replacements ──
        if (parikramaMetaOverride) {
            blogHtml = blogHtml
                .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(parikramaMetaOverride.title)}<\/title>`)
                .replace(/(<h1 class="blog-detail-title">)[^<]*(<\/h1>)/, `$1${escapeHtml(finalBlogTitle)}$2`);
        }

        blogHtml = applySharedLayout(blogHtml, '/blogs');

        res.setHeader('Link', blogLinkHeader);
        res.vary('Accept');
        res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
        if (isMarkdownRequest || acceptsMarkdown(req)) {
            return res.type('text/markdown; charset=utf-8').send(htmlToBlogMarkdown(blogHtml, blogCanonicalUrl));
        }
        res.send(blogHtml);
    } catch (err) {
        console.error('SSR Blog Error:', err);
        res.redirect('/blogs');
    }
});

// Redirect direct /blog.html template access to /blogs
app.get('/blog.html', (req, res) => {
    return res.redirect(301, '/blogs');
});

// 4. Backward Compatibility Redirect for Legacy Links (/blog?id=XYZ)
app.get('/blog', async (req, res) => {
    const blogId = req.query.id;
    if (!blogId) return res.redirect('/blogs');

    try {
        if (supabase) {
            const { data, error } = await supabase
                .from('blogs')
                .select('title, slug')
                .eq('id', blogId)
                .single();

            if (data && !error) {
                // Perform a 301 permanent redirect to the new SEO-friendly URL slug
                const rawRedirectSlug = data.slug || slugify(data.title);
                const safeRedirectSlug = sanitizeSlugStrict(rawRedirectSlug);
                if (safeRedirectSlug) {
                    return res.redirect(301, `/blog/${safeRedirectSlug}`);
                }
                return res.redirect('/blogs');
            }
        }
        res.redirect('/blogs');
    } catch (err) {
        console.error('Redirect Error:', err);
        res.redirect('/blogs');
    }
});

// 5. Dynamic XML Sitemap Route (/sitemap.xml)
app.get('/sitemap.xml', async (req, res) => {
    try {
        const baseUrl = 'https://rudraanshyatra.com';
        const sitemapPath = path.join(__dirname, 'sitemap.xml');

        let urlBlocks = [];
        const seenLocs = new Set();

        if (fs.existsSync(sitemapPath)) {
            const staticXml = fs.readFileSync(sitemapPath, 'utf8');
            const matches = staticXml.match(/<url>[\s\S]*?<\/url>/gi) || [];
            matches.forEach(block => {
                const locMatch = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i);
                if (locMatch && locMatch[1]) {
                    seenLocs.add(locMatch[1].trim());
                    urlBlocks.push('  ' + block.trim());
                }
            });
        }

        if (urlBlocks.length === 0) {
            const fallbackPages = [
                '/', '/about', '/contact', '/faq', '/gallery', '/whats-included', '/blogs',
                '/adi-kailash', '/adi-kailash-from-pithoragarh', '/adi-kailash-from-kathgodam',
                '/adi-kailash-from-delhi', '/adi-kailash-patal-bhuvaneshwar', '/adi-kailash-peak',
                '/om-parvat', '/patal-bhuvaneshwar', '/khaliya-top', '/mt-kailash',
                '/darma-valley', '/panchachuli', '/haat-kalika-temple', '/jageshwar-dham',
                '/kainchi-dham', '/manokamna-temple', '/kali-mata-temple-kalapani',
                '/mostamanu-temple-pithoragarh', '/kamakhya-devi-temple-pithoragarh',
                '/chitai-golu-devta', '/privacy-policy', '/terms-and-conditions', '/refund-policy'
            ];
            fallbackPages.forEach(page => {
                const loc = page === '/' ? `${baseUrl}/` : `${baseUrl}${page}`;
                seenLocs.add(loc);
                urlBlocks.push(`  <url>
    <loc>${loc}</loc>
    <changefreq>weekly</changefreq>
    <priority>${page === '/' ? '1.0' : '0.8'}</priority>
  </url>`);
            });
        }

        // Append any additional dynamic blog posts from Supabase not already in sitemap.xml
        if (supabase) {
            const { data: blogs } = await supabase
                .from('blogs')
                .select('title, slug, updated_at, created_at')
                .order('created_at', { ascending: false });

            if (blogs && blogs.length > 0) {
                blogs.forEach(blog => {
                    const cleanSlug = sanitizeSlugStrict(blog.slug || slugify(blog.title));
                    if (cleanSlug) {
                        const loc = `${baseUrl}/blog/${cleanSlug}`;
                        if (!seenLocs.has(loc)) {
                            seenLocs.add(loc);
                            const lastMod = blog.updated_at || blog.created_at;
                            const dateStr = lastMod ? new Date(lastMod).toISOString().split('T')[0] : '';
                            const lastModTag = dateStr ? `\n    <lastmod>${escapeHtml(dateStr)}</lastmod>` : '';
                            urlBlocks.push(`  <url>
    <loc>${escapeHtml(loc)}</loc>${lastModTag}
    <changefreq>monthly</changefreq>
    <priority>0.85</priority>
  </url>`);
                        }
                    }
                });
            }
        }

        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9
        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">
${urlBlocks.join('\n\n')}
</urlset>
`;

        res.header('Content-Type', 'application/xml; charset=utf-8');
        res.status(200).send(xml);
    } catch (err) {
        console.error('Sitemap Generator Error:', err);
        res.status(500).send('Error generating sitemap');
    }
});

// Health & Status check endpoints
app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'ok', message: 'Rudraansh Yatra API Server is live and healthy', timestamp: new Date().toISOString() });
});

app.get('/api/status', (req, res) => {
    res.status(200).json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

app.get('/api/treks', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.status(200).json(getTreksCatalog());
});

// GET application version — admin-only diagnostic endpoint
app.get('/api/version', authenticateToken, requireAdmin, (req, res) => {
    const { exec } = require('child_process');
    exec('git log -n 1 --oneline && git status --porcelain', (err, stdout, stderr) => {
        const gitInfo = err ? `Error: ${err.message}` : stdout;

        const fs = require('fs');
        const path = require('path');
        const filesToCheck = ['admin.html', 'server.js', 'app.js'];
        const fileDetails = {};
        filesToCheck.forEach(file => {
            try {
                const stats = fs.statSync(path.join(__dirname, file));
                fileDetails[file] = {
                    size: stats.size,
                    mtime: stats.mtime.toISOString()
                };
            } catch (e) {
                fileDetails[file] = `Error: ${e.message}`;
            }
        });

        res.json({
            version: '1.0.9-diagnostics',
            status: 'Running',
            timestamp: new Date().toISOString(),
            supabase_initialized: !!supabase,
            supabase_url_exists: !!process.env.SUPABASE_URL,
            supabase_key_exists: !!process.env.SUPABASE_KEY,
            git: gitInfo.trim().split('\n'),
            files: fileDetails
        });
    });
});

// POST /api/admin/git-pull — pulls latest code from GitHub on the live server
app.post('/api/admin/git-pull', authenticateToken, requireAdmin, (req, res) => {
    const { exec } = require('child_process');
    exec('git checkout -- tmp/restart.txt package-lock.json 2>&1; git pull origin main 2>&1', { cwd: __dirname }, (err, stdout, stderr) => {
        const output = stdout || stderr || (err && err.message) || 'No output';
        res.json({
            success: !err,
            output: output.trim(),
            timestamp: new Date().toISOString()
        });
    });
});

// POST /api/admin/restart — exits the process so Hostinger auto-restarts with latest code
app.post('/api/admin/restart', authenticateToken, requireAdmin, (req, res) => {
    res.json({ success: true, message: 'Server restarting...', timestamp: new Date().toISOString() });
    setTimeout(() => {
        console.log('[Admin] Restart triggered via API');
        process.exit(0);
    }, 500);
});

// Login Route — rate limited to prevent brute-force attacks
app.post('/api/admin/login', adminLoginLimiter, async (req, res) => {
    const { username, passcode } = req.body || {};
    if (!username || !passcode) {
        return res.status(400).json({ error: 'Username and passcode are required' });
    }

    const cleanUsername = String(username).trim().toLowerCase().slice(0, 64);
    const rawPasscode = String(passcode);
    const cleanPasscode = rawPasscode.trim();

    // Fallback credentials loaded from environment variables (never hardcode passwords in source)
    const fallbackCredentials = {
        'admin': { id: '8de78fbd-2bfe-48c8-a83b-0d971d68cb92', username: 'admin', passcode: process.env.ADMIN_PASSCODE || '', role: 'admin', uuid_mapping: 'c380f706-58c2-4f0d-a74e-cd3691b62dd5' },
        'geetika': { id: '1e06f20b-51e9-4d5c-8c65-565393a13f7e', username: 'geetika', passcode: process.env.STAFF_GEETIKA_PASSCODE || '', role: 'staff', uuid_mapping: '00000000-0000-0000-0000-000000000002' },
        'mansi': { id: '4bdd728f-cab9-4e14-88ac-8705eb6d8f90', username: 'mansi', passcode: process.env.STAFF_MANSI_PASSCODE || '', role: 'staff', uuid_mapping: '00000000-0000-0000-0000-000000000005' },
        'sneha': { id: '4edec443-bafe-430f-bdd7-0526585d4c76', username: 'sneha', passcode: process.env.STAFF_SNEHA_PASSCODE || '', role: 'staff', uuid_mapping: '00000000-0000-0000-0000-000000000003' },
        'seema': { id: 'a4a9bac7-3ba2-48b5-81c3-b362c6275647', username: 'seema', passcode: process.env.STAFF_SEEMA_PASSCODE || '', role: 'staff', uuid_mapping: '00000000-0000-0000-0000-000000000001' },
        'simran': { id: 'e22366e8-7e52-434a-b4c0-98caba13f187', username: 'simran', passcode: process.env.STAFF_SIMRAN_PASSCODE || '', role: 'staff', uuid_mapping: '00000000-0000-0000-0000-000000000004' }
    };

    try {
        let userRecord = null;
        let dbConnError = null;

        if (supabase) {
            try {
                const { data, error } = await supabase
                    .from('staff_credentials')
                    .select('id, username, passcode, role, uuid_mapping')
                    .ilike('username', cleanUsername)
                    .limit(1);

                if (!error && Array.isArray(data) && data.length > 0) {
                    userRecord = data[0];
                } else if (error) {
                    dbConnError = error.message || 'Database query error';
                    console.warn('Supabase credentials query error:', dbConnError);
                }
            } catch (dbErr) {
                dbConnError = dbErr.message;
                console.warn('Supabase credentials fetch failed, falling back to static map:', dbErr.message);
            }
        } else {
            dbConnError = 'Supabase client not initialized';
        }

        if (!userRecord) {
            userRecord = fallbackCredentials[cleanUsername];
        }

        // Return uniform 401 message to prevent username enumeration and DB detail leakage
        if (!userRecord || !userRecord.passcode) {
            if (dbConnError) {
                return res.status(503).json({ error: 'Authentication service temporarily unavailable. Please try again.' });
            }
            return res.status(401).json({ error: 'Invalid Username or Passcode.' });
        }

        let isMatch = false;
        const storedPass = String(userRecord.passcode);

        if (storedPass.startsWith('$2a$') || storedPass.startsWith('$2b$')) {
            isMatch = (await bcrypt.compare(cleanPasscode, storedPass)) || (await bcrypt.compare(rawPasscode, storedPass));
        } else {
            // Exact case-sensitive match using timing-safe comparison for legacy plaintext records
            const expectedBuf = Buffer.from(storedPass, 'utf8');
            const candidateBuf = Buffer.from(rawPasscode, 'utf8');
            if (expectedBuf.length === candidateBuf.length && expectedBuf.length > 0) {
                isMatch = crypto.timingSafeEqual(expectedBuf, candidateBuf);
            }
        }

        // Resilient Fallback: If DB hash didn't match, verify against environment-configured fallback passcodes (exact case-sensitive match)
        if (!isMatch && fallbackCredentials[cleanUsername]) {
            const fallbackPass = String(fallbackCredentials[cleanUsername].passcode || '');
            if (fallbackPass) {
                const fbBuf = Buffer.from(fallbackPass, 'utf8');
                const candBuf = Buffer.from(rawPasscode, 'utf8');
                if (fbBuf.length === candBuf.length && crypto.timingSafeEqual(fbBuf, candBuf)) {
                    isMatch = true;
                    if (supabase && userRecord.id) {
                        try {
                            const syncHash = await bcrypt.hash(rawPasscode, 12);
                            await supabase.from('staff_credentials').update({ passcode: syncHash }).eq('id', userRecord.id);
                            console.log(`[Auth] Resynchronized Supabase password hash for ${cleanUsername}`);
                        } catch (syncErr) {
                            console.warn('[Auth] Failed to sync password hash:', syncErr.message);
                        }
                    }
                }
            }
        }

        if (!isMatch) {
            return res.status(401).json({ error: 'Invalid Username or Passcode.' });
        }

        // Auto-upgrade legacy plaintext passcodes to bcrypt hashes on successful login
        if (supabase && userRecord.id && !storedPass.startsWith('$2a$') && !storedPass.startsWith('$2b$')) {
            try {
                const upgradedHash = await bcrypt.hash(rawPasscode, 12);
                await supabase.from('staff_credentials').update({ passcode: upgradedHash }).eq('id', userRecord.id);
            } catch (upgradeErr) {
                console.warn('[Security] Failed to auto-upgrade password hash:', upgradeErr.message);
            }
        }

        const safeRole = (userRecord.role || 'staff').toLowerCase().trim() === 'admin' ? 'admin' : 'staff';
        const userPayload = {
            id: userRecord.id,
            username: userRecord.username,
            role: safeRole,
            uuid_mapping: userRecord.uuid_mapping || ''
        };
        const token = jwt.sign(userPayload, JWT_SECRET, { algorithm: 'HS256', expiresIn: '24h' });
        invalidateAuthUserCache(userPayload.id);

        res.json({
            token,
            user: userPayload
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Internal server error during login' });
    }
});

// Logout Route — Revokes JWT token server-side immediately
app.post('/api/admin/logout', (req, res) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token) {
        tokenBlacklist.add(token);
        // Clean up token from memory after 24 hours
        setTimeout(() => tokenBlacklist.delete(token), 24 * 60 * 60 * 1000);
    }
    res.json({ success: true, message: 'Logged out and token revoked successfully' });
});

// ==========================================
// PUBLIC INQUIRY API ENDPOINTS
// ==========================================

// ─── Sequential Booking ID Generator ─────────────────────────────────────────
// Format: RY-YYYY-NNNN  e.g. RY-2026-0001, RY-2026-0002, ...
// Queries the DB for the highest existing serial in the current year and
// returns the next one. Thread-safe enough for the traffic volume of this app.
async function getNextBookingId() {
    const year = new Date().getFullYear();
    const prefix = `RY-${year}-`;

    // Fetch all booking_ids that match the current year's sequential format
    const { data, error } = await supabase
        .from('bookings')
        .select('booking_id')
        .like('booking_id', `${prefix}%`);

    let maxSeq = 0;
    if (data && data.length > 0) {
        data.forEach(row => {
            // Match only the clean sequential format RY-YYYY-NNNN (4+ digits, no extra dashes)
            const match = (row.booking_id || '').match(/^RY-\d{4}-(\d+)$/);
            if (match) {
                const seq = parseInt(match[1], 10);
                if (seq > maxSeq) maxSeq = seq;
            }
        });
    }

    const nextSeq = maxSeq + 1;
    // Zero-pad to 4 digits (grows automatically beyond 9999: 10000, 10001, ...)
    const paddedSeq = String(nextSeq).padStart(4, '0');
    return `${prefix}${paddedSeq}`;
}

// GET /api/bookings/next-id  — Admin panel calls this to get the next ID before saving
app.get('/api/bookings/next-id', authenticateToken, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Supabase not initialized' });
        const nextId = await getNextBookingId();
        res.json({ booking_id: nextId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Create Website Inquiry Lead from Public page (saves directly to LEADS table)
app.post('/api/bookings', publicFormLimiter, async (req, res) => {
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const { packageName, name, phone, date, travelers, message } = body;
    if (!name || !phone || typeof name !== 'string' || typeof phone !== 'string') {
        return res.status(400).json({ error: 'Name and Phone are required' });
    }
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });

        const cleanName = name.trim().slice(0, 120);
        const cleanPhone = phone.trim().slice(0, 32);
        const cleanEmail = String(body.email || '').trim().slice(0, 160);
        const cleanPackage = packageName ? String(packageName).trim().slice(0, 160) : '';
        const cleanDate = date ? String(date).trim().slice(0, 32) : null;
        const cleanTravelers = Math.min(50, Math.max(1, parseInt(travelers, 10) || 1));
        const cleanMessage = message ? String(message).trim().slice(0, 1000) : '';

        if (!cleanName || cleanPhone.replace(/\D/g, '').length < 7) {
            return res.status(400).json({ error: 'Please provide a valid name and phone number.' });
        }

        let remarksContent = '';
        if (cleanPackage) {
            remarksContent += `Package: ${cleanPackage}`;
        }
        if (cleanMessage) {
            if (remarksContent) remarksContent += ' | ';
            remarksContent += `Special Notes: ${cleanMessage}`;
        }

        // Permanent deduplication: suppress if a lead with the same phone already exists
        const normalizePhone = (p) => (p || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10);
        const normPhone = normalizePhone(cleanPhone);
        if (normPhone.length >= 7) {
            const { data: existing } = await supabase
                .from('leads')
                .select('id, phone')
                .ilike('phone', `%${normPhone.slice(-7)}%`)
                .limit(20);
            const match = (existing || []).find(l => normalizePhone(l.phone) === normPhone);
            if (match) {
                console.log('Duplicate website lead suppressed (existing phone):', match.id);
                return res.status(200).json({ success: true, lead_id: match.id, duplicate: true });
            }
        }

        const leadData = {
            name: cleanName,
            phone: cleanPhone,
            email: cleanEmail,
            source: 'Website Inquiry',
            status: 'NEW',
            assigned_to: null,
            remarks: remarksContent,
            travel_date: cleanDate,
            travelers: cleanTravelers,
            created_at: new Date().toISOString()
        };

        const { data: newLead, error } = await supabase.from('leads').insert([leadData]).select('id').single();
        if (error) throw error;
        res.status(201).json({ success: true, lead_id: newLead ? newLead.id : null });
    } catch (err) {
        console.error('[POST /api/bookings Error]:', err);
        res.status(500).json({ error: 'Unable to submit booking inquiry.' });
    }
});

// Create Custom Requests from Wizard
app.post('/api/custom-requests', publicFormLimiter, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
            return res.status(400).json({ error: 'Invalid request payload' });
        }

        const name = String(req.body.name || '').trim().slice(0, 120);
        const phone = String(req.body.phone || '').trim().slice(0, 32);
        const email = String(req.body.email || '').trim().toLowerCase().slice(0, 160);
        const destination = String(req.body.destination || 'Custom Yatra').trim().slice(0, 120);
        const days = Math.min(60, Math.max(1, parseInt(req.body.days, 10) || 6));
        const requests = String(req.body.requests || '').trim().slice(0, 1000);

        if (!name || (!phone && !email)) {
            return res.status(400).json({ error: 'Name and phone or email are required.' });
        }

        const sanitizedRequest = { name, phone, email, destination, days, requests };
        const { error } = await supabase
            .from('custom_requests')
            .insert([sanitizedRequest]);
        if (error) throw error;

        // Also insert into leads table (with dedup)
        const normPhoneFn = (p) => (p || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10);
        const normPhone = normPhoneFn(phone);
        let isDup = false;
        if (normPhone.length >= 7) {
            try {
                const { data: matchedLeads } = await supabase
                    .from('leads')
                    .select('phone')
                    .ilike('phone', `%${normPhone.slice(-7)}%`)
                    .limit(20);
                isDup = (matchedLeads || []).some(l => normPhoneFn(l.phone) === normPhone);
            } catch (e) { }
        }
        if (!isDup) {
            const remarksStr = `Destination: ${destination} | Duration: ${days} days | Notes: ${requests}`;
            await supabase.from('leads').insert([{
                name: name || 'Website Visitor',
                phone,
                email,
                source: 'Website Custom Trip Wizard',
                status: 'NEW',
                assigned_to: null,
                remarks: remarksStr,
                created_at: new Date().toISOString()
            }]);
        }

        res.status(201).json({ success: true });
    } catch (err) {
        console.error('[POST /api/custom-requests Error]:', err);
        res.status(500).json({ error: 'Unable to submit custom trip request.' });
    }
});

// Create Discount Registrations & issue coupon code server-side
app.post('/api/discount-registrations', publicFormLimiter, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
            return res.status(400).json({ error: 'Invalid registration payload' });
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const fullCouponCode = process.env.DISCOUNT_COUPON_CODE || 'RUDRA10';
        const partialCouponCode = process.env.DISCOUNT_PARTIAL_COUPON_CODE || 'RUDRA5';

        const name = String(req.body.name || '').trim().slice(0, 120);
        const phone = String(req.body.phone || '').trim().slice(0, 32);
        const email = String(req.body.email || '').trim().toLowerCase().slice(0, 160);
        const travelers = Math.min(50, Math.max(1, parseInt(req.body.travelers, 10) || 1));
        const destination = String(req.body.destination || 'Adi Kailash & Om Parvat Yatra').trim().slice(0, 160);

        const hasEmail = emailRegex.test(email);
        const hasPhone = phone.replace(/\D/g, '').length >= 10;
        const discountPercent = (hasEmail ? 5 : 0) + (hasPhone ? 5 : 0);

        if (!name || discountPercent === 0) {
            return res.status(400).json({
                error: 'Please provide your name and a valid email or WhatsApp phone number.'
            });
        }

        const couponCode = discountPercent >= 10 ? fullCouponCode : partialCouponCode;
        const normDiscountFn = (p) => (p || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10);
        const normPhone = normDiscountFn(phone);

        // Deduplicate repeat discount claims per phone/email to prevent DB flooding
        let alreadyClaimed = false;
        try {
            if (normPhone.length >= 10) {
                const { data: existingPhone } = await supabase
                    .from('discount_registrations')
                    .select('phone')
                    .ilike('phone', `%${normPhone.slice(-7)}%`)
                    .limit(10);
                if ((existingPhone || []).some(r => normDiscountFn(r.phone) === normPhone)) {
                    alreadyClaimed = true;
                }
            }
            if (!alreadyClaimed && hasEmail) {
                const { data: existingEmail } = await supabase
                    .from('discount_registrations')
                    .select('id')
                    .eq('email', email)
                    .limit(1);
                if (existingEmail && existingEmail.length > 0) alreadyClaimed = true;
            }
        } catch (e) { }

        if (!alreadyClaimed) {
            const { error } = await supabase
                .from('discount_registrations')
                .insert([{
                    name,
                    phone,
                    email,
                    travelers,
                    destination,
                    verified: true
                }]);
            if (error) throw error;

            let leadDup = false;
            if (normPhone.length >= 7) {
                try {
                    const { data: matchedLeads } = await supabase
                        .from('leads')
                        .select('phone')
                        .ilike('phone', `%${normPhone.slice(-7)}%`)
                        .limit(20);
                    leadDup = (matchedLeads || []).some(l => normDiscountFn(l.phone) === normPhone);
                } catch (e) { }
            }
            if (!leadDup) {
                await supabase.from('leads').insert([{
                    name: name || 'Website Visitor',
                    phone,
                    email,
                    source: 'Website Discount Popup',
                    status: 'NEW',
                    assigned_to: null,
                    remarks: `Discount: ${discountPercent}% | Coupon Code: ${couponCode} | Destination: ${destination} | Travelers: ${travelers}`,
                    created_at: new Date().toISOString()
                }]);
            }
        }

        res.status(alreadyClaimed ? 200 : 201).json({
            success: true,
            discountPercent,
            couponCode
        });
    } catch (err) {
        console.error('[POST /api/discount-registrations Error]:', err);
        res.status(500).json({ error: 'Unable to process discount registration.' });
    }
});

// Get Public Gallery
app.get('/api/gallery', async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Supabase client not initialized' });
        const { data, error } = await supabase.from('gallery').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// PROTECTED SECURED ADMIN/STAFF ENDPOINTS
// ==========================================

// Helper to parse yatra_status & completed_at from row or message tag
function enrichBookingYatraStatus(row) {
    if (!row) return row;
    let yatraStatus = row.yatra_status;
    let completedAt = row.completed_at;
    if (!yatraStatus && row.message) {
        const match = row.message.match(/\[YatraStatus:\s*([^\|\]]+)(?:\|\s*CompletedAt:\s*([^\]]+))?\]/i);
        if (match) {
            yatraStatus = match[1].trim();
            if (match[2]) completedAt = match[2].trim();
        }
    }
    if (!yatraStatus) {
        yatraStatus = 'In Progress';
    }
    return {
        ...row,
        yatra_status: yatraStatus,
        completed_at: completedAt || (yatraStatus === 'Yatra Completed' ? (row.travel_date || row.created_at) : null)
    };
}

// Bookings CRUD
app.get('/api/admin/bookings', authenticateToken, async (req, res) => {
    try {
        let query = supabase.from('bookings').select('*');
        if (req.user.role !== 'admin') {
            const agentUuid = getStaffOwnBookingsFilter(req.user);
            if (!agentUuid) {
                return res.json([]);
            }
            query = query.or(`assigned_to.eq.${agentUuid},user_id.eq.${agentUuid}`);
        }
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;

        // Ensure pickup_point & yatra_status are enriched even if columns are not yet in Supabase schema
        // Also ensure special notes / remarks from linked lead are enriched if booking message is tags-only or empty
        const needLeadIds = (data || [])
            .filter(r => r.lead_id && !(r.message || '').replace(/\[Pickup:\s*[^\]]+\]\n?/gi, '').replace(/\[YatraStatus:\s*[^\]]+\]\n?/gi, '').trim())
            .map(r => r.lead_id);

        let leadRemarksMap = {};
        if (needLeadIds.length > 0) {
            try {
                const { data: leadRows } = await supabase.from('leads').select('id, remarks, notes').in('id', needLeadIds);
                (leadRows || []).forEach(l => {
                    const txt = (l.remarks || l.notes || '').trim();
                    if (txt) leadRemarksMap[l.id] = txt;
                });
            } catch (leadFetchErr) {
                console.warn('[Bookings API] Error enriching remarks from leads:', leadFetchErr.message);
            }
        }

        const enrichedData = (data || []).map(row => {
            let msg = row.message || '';
            const cleanMsg = msg.replace(/\[Pickup:\s*[^\]]+\]\n?/gi, '').replace(/\[YatraStatus:\s*[^\]]+\]\n?/gi, '').trim();
            if (!cleanMsg && row.lead_id && leadRemarksMap[row.lead_id]) {
                const tagMatches = [];
                const pTag = msg.match(/\[Pickup:\s*([^\]]+)\]/i);
                if (pTag) tagMatches.push(pTag[0]);
                const yTag = msg.match(/\[YatraStatus:\s*([^\]]+)\]/i);
                if (yTag) tagMatches.push(yTag[0]);
                msg = tagMatches.length > 0 ? `${tagMatches.join('\n')}\n${leadRemarksMap[row.lead_id]}` : leadRemarksMap[row.lead_id];
            }

            let pickup = row.pickup_point;
            if (!pickup && msg) {
                const tagMatch = msg.match(/\[Pickup:\s*([^\]]+)\]/i);
                if (tagMatch) {
                    pickup = tagMatch[1].trim();
                } else {
                    const stdPickups = ["Delhi to Delhi", "Kathgodam to Kathgodam", "Dehradun to Dehradun", "Dharchula to Dharchula", "Pithoragarh to Pithoragarh"];
                    for (const sp of stdPickups) {
                        if (msg.toLowerCase().includes(sp.toLowerCase())) {
                            pickup = sp;
                            break;
                        }
                    }
                    if (!pickup && /dheradun\s+to\s+dheradun/i.test(msg)) pickup = "Dehradun to Dehradun";
                    if (!pickup && /dharchula\s+to\s+darchula/i.test(msg)) pickup = "Dharchula to Dharchula";
                }
            }
            const withYatra = enrichBookingYatraStatus({ ...row, message: msg });
            return {
                ...withYatra,
                message: msg,
                pickup_point: pickup || null
            };
        });

        res.json(enrichedData);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const ALLOWED_BOOKING_ADMIN_FIELDS = [
    'booking_id', 'lead_id', 'name', 'phone', 'email', 'package_name', 'destination',
    'travel_date', 'travelers', 'pickup_point', 'message', 'user_id', 'assigned_to',
    'yatra_status', 'completed_at', 'created_at'
];
const ALLOWED_BOOKING_STAFF_FIELDS = [
    'name', 'package_name', 'destination', 'travel_date', 'travelers', 'message'
];

const OPTIONAL_BOOKING_SCHEMA_COLS = ['pickup_point', 'destination', 'yatra_status', 'completed_at'];

function hasMissingBookingSchemaColumn(error) {
    const msg = String((error && error.message) || '');
    return OPTIONAL_BOOKING_SCHEMA_COLS.some(col => msg.includes(col));
}

function buildSchemaSafeBookingRecord(record, existingMessage, error) {
    const msg = String((error && error.message) || '');
    const copy = { ...record };
    let messageText = copy.message !== undefined ? String(copy.message || '') : String(existingMessage || '');

    const pickup = copy.pickup_point;
    const yatraStatus = copy.yatra_status;
    const completedAt = copy.completed_at;

    // Strip non-standard optional columns so retry doesn't cascade-fail on the next missing column
    delete copy.pickup_point;
    delete copy.yatra_status;
    delete copy.completed_at;
    if (msg.includes('destination')) {
        delete copy.destination;
    }

    if (pickup) {
        messageText = messageText.replace(/\[Pickup:\s*[^\]]+\]\n?/gi, '').trim();
        messageText = messageText ? `[Pickup: ${pickup}]\n${messageText}` : `[Pickup: ${pickup}]`;
    }
    if (yatraStatus) {
        const compPart = completedAt ? ` | CompletedAt: ${completedAt}` : '';
        const statusTag = `[YatraStatus: ${yatraStatus}${compPart}]`;
        messageText = messageText.replace(/\[YatraStatus:\s*[^\]]+\]\n?/gi, '').trim();
        messageText = messageText ? `${statusTag}\n${messageText}` : statusTag;
    }

    if (pickup || yatraStatus || copy.message !== undefined) {
        copy.message = messageText.trim();
    }
    return copy;
}

app.post('/api/admin/bookings', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const rawItems = Array.isArray(req.body) ? req.body : [req.body];
        const items = rawItems.map(item => pickFields(item, ALLOWED_BOOKING_ADMIN_FIELDS)).filter(o => Object.keys(o).length > 0);
        if (items.length === 0) {
            return res.status(400).json({ error: 'No valid booking fields provided.' });
        }
        const { error } = await supabase.from('bookings').insert(items);

        if (error && hasMissingBookingSchemaColumn(error)) {
            console.warn('[Bookings POST] Schema cache error detected, applying fallback:', error.message);
            const safeItems = items.map(item => buildSchemaSafeBookingRecord(item, '', error));
            const { error: retryErr } = await supabase.from('bookings').insert(safeItems);
            if (retryErr) throw retryErr;
            return res.status(201).json({ success: true, fallback: true });
        }

        if (error) throw error;
        res.status(201).json({ success: true });
    } catch (err) {
        console.error('[Bookings POST Error]:', err);
        res.status(500).json({ error: 'Failed to create booking.' });
    }
});

async function handleBookingUpdate(req, res, targetFilter) {
    try {
        let lookupQuery = supabase.from('bookings').select('id, booking_id, assigned_to, user_id, message');
        if (targetFilter.id) {
            lookupQuery = lookupQuery.eq('id', targetFilter.id);
        } else if (targetFilter.booking_id) {
            lookupQuery = lookupQuery.eq('booking_id', targetFilter.booking_id);
        } else {
            return res.status(400).json({ error: 'Booking identifier required' });
        }
        const { data: existingBooking, error: fetchErr } = await lookupQuery.maybeSingle();
        if (fetchErr) throw fetchErr;
        if (!existingBooking) {
            return targetFilter.id
                ? res.status(404).json({ error: 'Booking not found' })
                : res.json({ success: true, updated: 0 });
        }

        const isAdmin = req.user.role === 'admin';
        if (!isAdmin) {
            const agentUuid = getStaffOwnBookingsFilter(req.user);
            if (!agentUuid || (existingBooking.assigned_to !== agentUuid && existingBooking.user_id !== agentUuid)) {
                return res.status(403).json({ error: 'Permission denied' });
            }
        }

        const payload = pickFields(
            req.body,
            isAdmin ? ALLOWED_BOOKING_ADMIN_FIELDS : ALLOWED_BOOKING_STAFF_FIELDS
        );
        if (Object.keys(payload).length === 0) {
            return res.status(400).json({ error: 'No updatable fields provided.' });
        }

        let usedFallback = false;
        const { error } = await supabase.from('bookings').update(payload).eq('id', existingBooking.id);

        if (error && hasMissingBookingSchemaColumn(error)) {
            console.warn('[Bookings PUT] Schema cache error detected, applying fallback:', error.message);
            const safePayload = buildSchemaSafeBookingRecord(payload, existingBooking.message, error);
            const { error: retryErr } = await supabase.from('bookings').update(safePayload).eq('id', existingBooking.id);
            if (retryErr) throw retryErr;
            usedFallback = true;
        } else if (error) {
            throw error;
        }

        if (isAdmin && payload.yatra_status === 'Yatra Completed' && existingBooking.booking_id) {
            await syncBillToFullyPaid(existingBooking.booking_id);
        } else if (isAdmin && payload.yatra_status === 'Cancelled' && existingBooking.booking_id) {
            await syncBillToCancelled(existingBooking.booking_id);
        }

        // Sync date, travelers, pickup point to linked invoice in booking_bills
        try {
            const bId = existingBooking.booking_id;
            if (bId) {
                const billSync = {};
                if (payload.travel_date) billSync.tour_start_date = payload.travel_date;
                if (payload.travelers) billSync.group_size = parseInt(payload.travelers, 10) || 1;
                if (isAdmin && payload.pickup_point) billSync.pickup_point = payload.pickup_point;
                if (Object.keys(billSync).length > 0) {
                    await supabase.from('booking_bills').update(billSync).eq('booking_id', bId);
                }
            }
        } catch (syncErr) {
            console.warn('[Sync Booking -> Bill Warning]:', syncErr.message);
        }

        res.json({ success: true, ...(usedFallback ? { fallback: true } : {}) });
    } catch (err) {
        console.error('[Bookings PUT Error]:', err);
        res.status(500).json({ error: 'Failed to update booking.' });
    }
}

app.put('/api/admin/bookings', authenticateToken, async (req, res) => {
    const bookingId = req.query.booking_id || (req.body && req.body.booking_id);
    if (!bookingId) {
        return res.status(400).json({ error: 'booking_id query parameter is required.' });
    }
    return handleBookingUpdate(req, res, { booking_id: String(bookingId).trim() });
});

app.put('/api/admin/bookings/:id', authenticateToken, async (req, res) => {
    return handleBookingUpdate(req, res, { id: req.params.id });
});

app.delete('/api/admin/bookings', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const leadId = req.query.lead_id ? String(req.query.lead_id).trim() : '';
        if (!leadId) {
            return res.status(400).json({ error: 'lead_id query parameter is required.' });
        }
        const { data: matchingRows, error: findErr } = await supabase
            .from('bookings')
            .select('id, booking_id')
            .eq('lead_id', leadId);
        if (findErr) throw findErr;
        for (const row of (matchingRows || [])) {
            if (row.booking_id) {
                await syncBillToCancelled(row.booking_id);
            }
        }
        const { error } = await supabase.from('bookings').delete().eq('lead_id', leadId);
        if (error) throw error;
        res.json({ success: true, deleted: (matchingRows || []).length });
    } catch (err) {
        console.error('[Bookings DELETE by lead_id Error]:', err);
        res.status(500).json({ error: 'Failed to delete bookings for lead.' });
    }
});

app.delete('/api/admin/bookings/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const bRow = await supabase.from('bookings').select('booking_id').eq('id', req.params.id).single();
        if (bRow?.data?.booking_id) {
            await syncBillToCancelled(bRow.data.booking_id);
        }
        const { error } = await supabase.from('bookings').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        console.error('[Bookings DELETE Error]:', err);
        res.status(500).json({ error: 'Failed to delete booking.' });
    }
});

// Helper: automatically mark linked bill as Fully Paid when Yatra is Completed
async function syncBillToFullyPaid(bookingId) {
    if (!supabase || !bookingId) return;
    try {
        const { data: bills, error } = await supabase
            .from('booking_bills')
            .select('*')
            .eq('booking_id', bookingId);

        if (error || !bills || bills.length === 0) return;

        for (const bill of bills) {
            if (bill.payment_status === 'Fully Paid' && parseFloat(bill.balance_remaining || 0) <= 0) {
                continue;
            }

            const totalBilled = parseFloat(bill.total_package_amount || 0);
            const discount = parseFloat(bill.discount || 0);
            const netAmount = Math.max(0, totalBilled - discount);
            const payments = Array.isArray(bill.payments_received) ? bill.payments_received : [];
            const totalPaid = payments.reduce((sum, p) => sum + (parseFloat(p.amountPaid) || 0), 0);
            const remaining = Math.max(0, netAmount - totalPaid);

            let updatedPayments = [...payments];
            if (remaining > 0) {
                updatedPayments.push({
                    receiptId: 'REC-CMPL-' + Date.now() + Math.floor(Math.random() * 100),
                    amountPaid: remaining,
                    date: new Date().toISOString().split('T')[0],
                    paymentMode: 'Direct/Cash',
                    paymentType: 'Final Settlement (Trip Completed)'
                });
            }

            await supabase
                .from('booking_bills')
                .update({
                    payment_status: 'Fully Paid',
                    balance_remaining: 0,
                    payments_received: updatedPayments
                })
                .eq('id', bill.id);

            console.log(`[Billing Sync] Bill for ${bookingId} auto-marked as Fully Paid upon Yatra Completion`);
        }
    } catch (err) {
        console.warn('[Billing Sync Error]:', err.message);
    }
}

async function syncBillToCancelled(bookingId) {
    if (!supabase || !bookingId) return;
    try {
        const { data: bills, error } = await supabase
            .from('booking_bills')
            .select('*')
            .eq('booking_id', bookingId);

        if (error || !bills || bills.length === 0) return;

        for (const bill of bills) {
            await supabase
                .from('booking_bills')
                .update({
                    payment_status: 'Cancelled',
                    balance_remaining: 0
                })
                .eq('id', bill.id);

            console.log(`[Billing Sync] Bill for ${bookingId} auto-marked as Cancelled upon Booking Cancellation`);
        }
    } catch (err) {
        console.warn('[Billing Sync Error]:', err.message);
    }
}

// PATCH /api/admin/bookings/:id/yatra-status — update booking lifecycle status (admin only)
app.patch('/api/admin/bookings/:id/yatra-status', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Supabase not initialized' });
        const { yatra_status } = req.body;
        const validStatuses = ['In Progress', 'Yatra Completed', 'Cancelled'];
        if (!yatra_status || !validStatuses.includes(yatra_status)) {
            return res.status(400).json({ error: `Invalid yatra_status. Must be one of: ${validStatuses.join(', ')}` });
        }
        const completed_at = yatra_status === 'Yatra Completed' ? new Date().toISOString() : null;
        const payload = { yatra_status };
        if (completed_at) payload.completed_at = completed_at;

        let finalBooking = null;
        const { data, error } = await supabase
            .from('bookings')
            .update(payload)
            .eq('id', req.params.id)
            .select()
            .single();

        if (error) {
            // Schema fallback: if columns don't exist yet in Supabase, embed in message field
            if (error.message && (error.message.includes('yatra_status') || error.message.includes('completed_at'))) {
                console.warn('[PATCH yatra-status] Schema column missing, falling back to message tag');
                const { data: currentBooking } = await supabase.from('bookings').select('*').eq('id', req.params.id).single();
                if (currentBooking) {
                    let cleanMsg = (currentBooking.message || '').replace(/\[YatraStatus:\s*[^\]]+\]\n?/gi, '').trim();
                    const statusTag = `[YatraStatus: ${yatra_status}${completed_at ? ' | CompletedAt: ' + completed_at : ''}]`;
                    const newMsg = cleanMsg ? `${statusTag}\n${cleanMsg}` : statusTag;
                    const { error: msgErr } = await supabase.from('bookings').update({ message: newMsg }).eq('id', req.params.id);
                    if (msgErr) throw msgErr;
                    finalBooking = { ...currentBooking, message: newMsg, yatra_status, completed_at };
                    if (yatra_status === 'Yatra Completed' && finalBooking?.booking_id) {
                        await syncBillToFullyPaid(finalBooking.booking_id);
                    } else if (yatra_status === 'Cancelled' && finalBooking?.booking_id) {
                        await syncBillToCancelled(finalBooking.booking_id);
                    }
                    return res.json({ success: true, data: enrichBookingYatraStatus(finalBooking), fallback: true });
                }
            }
            throw error;
        } else {
            finalBooking = data;
        }

        // When Yatra is marked Completed, automatically update linked bill to Fully Paid
        if (yatra_status === 'Yatra Completed' && finalBooking?.booking_id) {
            await syncBillToFullyPaid(finalBooking.booking_id);
        } else if (yatra_status === 'Cancelled' && finalBooking?.booking_id) {
            await syncBillToCancelled(finalBooking.booking_id);
        }

        res.json({ success: true, data: enrichBookingYatraStatus(finalBooking) });
    } catch (err) {
        console.error('[PATCH yatra-status Error]:', err);
        res.status(500).json({ error: err.message });
    }
});

// ─── Phase 4: Analytics API Endpoints ──────────────────────────────────────

// GET /api/analytics/completed-yatras — fetch completed yatras with optional filters
app.get('/api/analytics/completed-yatras', authenticateToken, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const { month, year, staff_id } = req.query;

        let query = supabase.from('bookings').select('*');
        if (req.user.role !== 'admin') {
            const ownUuid = getStaffOwnBookingsFilter(req.user);
            if (!ownUuid) return res.json([]);
            query = query.or(`assigned_to.eq.${ownUuid},user_id.eq.${ownUuid}`);
        } else if (staff_id) {
            const safeStaffId = String(staff_id).trim();
            if (!/^[a-zA-Z0-9_-]{1,64}$/.test(safeStaffId)) {
                return res.status(400).json({ error: 'Invalid staff_id parameter' });
            }
            query = query.or(`assigned_to.eq.${safeStaffId},user_id.eq.${safeStaffId}`);
        }

        const { data, error } = await query;
        if (error) throw error;

        // Enrich each row with schema-resilient yatra_status & completed_at
        let completed = (data || []).map(enrichBookingYatraStatus).filter(b => b.yatra_status === 'Yatra Completed');

        if (month && year) {
            completed = completed.filter(b => {
                const dateStr = b.completed_at || b.travel_date;
                if (!dateStr) return false;
                const d = new Date(dateStr);
                return d.getFullYear() === parseInt(year) && (d.getMonth() + 1) === parseInt(month);
            });
        } else if (year) {
            completed = completed.filter(b => {
                const dateStr = b.completed_at || b.travel_date;
                if (!dateStr) return false;
                const d = new Date(dateStr);
                return d.getFullYear() === parseInt(year);
            });
        }

        completed.sort((a, b) => new Date(b.completed_at || b.travel_date || 0) - new Date(a.completed_at || a.travel_date || 0));

        res.json(completed);
    } catch (err) {
        console.error('[GET completed-yatras Error]:', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/analytics/monthly-incentives?year=2026&staff_id= — month-wise incentive breakdown
app.get('/api/analytics/monthly-incentives', authenticateToken, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Supabase not initialized' });
        const { staff_id, year = new Date().getFullYear() } = req.query;
        const yr = parseInt(year);

        // Canonical staff key lookup so UUIDs and usernames for the same staff member combine cleanly
        const canonicalStaffMap = {
            'c380f706-58c2-4f0d-a74e-cd3691b62dd5': 'admin', '8de78fbd-2bfe-48c8-a83b-0d971d68cb92': 'admin',
            '00000000-0000-0000-0000-000000000001': 'seema', 'a4a9bac7-3ba2-48b5-81c3-b362c6275647': 'seema',
            '00000000-0000-0000-0000-000000000002': 'geetika', '1e06f20b-51e9-4d5c-8c65-565393a13f7e': 'geetika',
            '00000000-0000-0000-0000-000000000003': 'sneha', '4edec443-bafe-430f-bdd7-0526585d4c76': 'sneha',
            '00000000-0000-0000-0000-000000000004': 'simran', 'e22366e8-7e52-434a-b4c0-98caba13f187': 'simran',
            '00000000-0000-0000-0000-000000000005': 'mansi', '4bdd728f-cab9-4e14-88ac-8705eb6d8f90': 'mansi'
        };
        const getCanonicalKey = (raw) => {
            const k = (raw || 'unassigned').toString().toLowerCase().trim();
            return canonicalStaffMap[k] || k;
        };

        const { data: allBookings, error: bErr } = await supabase.from('bookings').select('*');
        if (bErr) throw bErr;

        // Staff users may ONLY inspect their own incentive metrics
        const effectiveStaffFilter = (req.user.role === 'admin')
            ? staff_id
            : (req.user.uuid_mapping || req.user.username);
        const targetStaffCanon = effectiveStaffFilter ? getCanonicalKey(effectiveStaffFilter) : null;

        // Enrich all bookings for the specified year (keep non-cancelled to evaluate monthly qualification)
        const yearBookings = (allBookings || [])
            .map(enrichBookingYatraStatus)
            .filter(b => {
                if (b.yatra_status === 'Cancelled') return false;
                if (targetStaffCanon && getCanonicalKey(b.assigned_to || b.user_id) !== targetStaffCanon) return false;
                const dateStr = b.completed_at || b.travel_date || b.created_at;
                if (!dateStr) return false;
                return new Date(dateStr).getFullYear() === yr;
            });

        // Cross-reference billing by booking_id OR booking_uuid
        let billMap = {};
        let billUuidMap = {};
        if (yearBookings.length > 0) {
            const { data: bills } = await supabase
                .from('booking_bills')
                .select('booking_id, booking_uuid, total_package_amount, discount, payment_status');
            (bills || []).forEach(b => {
                const entry = {
                    net: Math.max(0, parseFloat(b.total_package_amount || 0) - parseFloat(b.discount || 0)),
                    payment_status: b.payment_status || ''
                };
                if (b.booking_id) billMap[b.booking_id] = entry;
                if (b.booking_uuid) billUuidMap[b.booking_uuid] = entry;
            });
        }

        const getBillForBooking = (booking) => {
            return billMap[booking.booking_id] || billMap[booking.id] || billUuidMap[booking.id] || {
                net: Math.max(0, parseFloat(booking.total_package_amount || booking.total_amount || booking.amount || 0)),
                payment_status: ''
            };
        };

        // Compute per-(staff, month) total bookings & sales for threshold check (from Nov 2026: >= 4 bookings AND >= ₹1,10,000 sales)
        const staffMonthTotals = {};
        yearBookings.forEach(booking => {
            const dateStr = booking.completed_at || booking.travel_date || booking.created_at;
            const m = new Date(dateStr).getMonth();
            if (m < 0 || m > 11) return;
            const billingInfo = getBillForBooking(booking);
            if (billingInfo.payment_status === 'Cancelled') return;
            const sKey = getCanonicalKey(booking.assigned_to || booking.user_id);
            const qKey = sKey + '|' + m;
            if (!staffMonthTotals[qKey]) staffMonthTotals[qKey] = { count: 0, sales: 0 };
            staffMonthTotals[qKey].count += 1;
            staffMonthTotals[qKey].sales += billingInfo.net;
        });

        // Build 12-month structure
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const monthlyData = Array.from({ length: 12 }, (_, i) => ({
            month: i + 1,
            month_name: MONTHS[i],
            yatras_completed: 0,
            net_revenue: 0,
            incentive_earned: 0,
            incentive_pending: 0
        }));

        yearBookings.forEach(booking => {
            const dateStr = booking.completed_at || booking.travel_date || booking.created_at;
            if (!dateStr) return;
            const m = new Date(dateStr).getMonth(); // 0-indexed
            if (m < 0 || m > 11) return;
            const billingInfo = getBillForBooking(booking);
            if (billingInfo.payment_status === 'Cancelled') return;

            const sKey = getCanonicalKey(booking.assigned_to || booking.user_id);
            const q = staffMonthTotals[sKey + '|' + m] || { count: 0, sales: 0 };
            const requiresThreshold = (yr > 2026 || (yr === 2026 && m >= 10)); // Nov 2026 onwards
            const qualified = !requiresThreshold || (q.count >= 4 && q.sales >= 110000);
            const incAmt = Math.round(billingInfo.net * 0.03);

            if (booking.yatra_status === 'Yatra Completed') {
                monthlyData[m].yatras_completed += 1;
                monthlyData[m].net_revenue += billingInfo.net;
                if (qualified) {
                    monthlyData[m].incentive_earned += incAmt;
                } else {
                    monthlyData[m].incentive_pending += incAmt;
                }
            } else {
                monthlyData[m].incentive_pending += incAmt;
            }
        });

        res.json({ year: yr, monthly: monthlyData });
    } catch (err) {
        console.error('[GET monthly-incentives Error]:', err);
        res.status(500).json({ error: err.message });
    }
});

// ───────────────────────────────────────────────────────────────────────────

// Lead History Log Endpoints
const ALLOWED_LEAD_HISTORY_FIELDS = ['lead_id', 'action'];
const ALLOWED_LEAD_ADMIN_FIELDS = [
    'name', 'phone', 'email', 'destination', 'source', 'status', 'final_status',
    'assigned_to', 'remarks', 'notes', 'follow_up_1', 'follow_up_2', 'travel_date',
    'travelers', 'created_at'
];
const ALLOWED_LEAD_STAFF_FIELDS = [
    'name', 'destination', 'status', 'final_status',
    'remarks', 'notes', 'follow_up_1', 'follow_up_2', 'travel_date', 'travelers'
];

app.get('/api/admin/leads-history', authenticateToken, async (req, res) => {
    try {
        const isAdmin = req.user.role === 'admin';
        const agentUuid = getStaffOwnBookingsFilter(req.user);

        if (!isAdmin && !agentUuid) {
            return res.json([]);
        }

        if (req.query.lead_id) {
            if (!isAdmin) {
                const { data: leadRow } = await supabase
                    .from('leads')
                    .select('assigned_to')
                    .eq('id', req.query.lead_id)
                    .maybeSingle();
                if (!leadRow || leadRow.assigned_to !== agentUuid) {
                    return res.status(403).json({ error: 'Permission denied' });
                }
            }
            const { data, error } = await supabase
                .from('lead_history')
                .select('*')
                .eq('lead_id', req.query.lead_id)
                .order('created_at', { ascending: false });
            if (error) throw error;
            return res.json(data || []);
        }

        if (!isAdmin) {
            const { data: ownLeads, error: leadsErr } = await supabase
                .from('leads')
                .select('id')
                .eq('assigned_to', agentUuid);
            if (leadsErr) throw leadsErr;
            const ownIds = (ownLeads || []).map(l => l.id).filter(Boolean);
            if (ownIds.length === 0) return res.json([]);
            const { data, error } = await supabase
                .from('lead_history')
                .select('*')
                .in('lead_id', ownIds.slice(0, 500))
                .order('created_at', { ascending: false })
                .limit(1000);
            if (error) throw error;
            return res.json(data || []);
        }

        const { data, error } = await supabase
            .from('lead_history')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(1000);
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/leads-history Error]:', err);
        res.status(500).json({ error: 'Failed to load lead history.' });
    }
});

app.post('/api/admin/leads-history', authenticateToken, async (req, res) => {
    try {
        const rawEntries = Array.isArray(req.body) ? req.body : [req.body];
        const actor = req.user.username || 'staff';
        const entries = rawEntries
            .map(entry => {
                if (!entry || typeof entry !== 'object') return null;
                const clean = pickFields(entry, ALLOWED_LEAD_HISTORY_FIELDS);
                const rawAction = String(clean.action || '').trim();
                const actType = String(entry.activity_type || '').trim();
                const descText = String(entry.description || entry.notes || '').trim();
                let actionText = rawAction || (actType && descText ? `${actType}: ${descText}` : (descText || actType));
                if (actionText && !/\bby\s+\S+/i.test(actionText)) {
                    actionText = `${actionText} by ${actor}`;
                }
                clean.action = actionText;
                return clean;
            })
            .filter(e => e && e.lead_id && e.action);
        if (entries.length === 0) {
            return res.status(400).json({ error: 'lead_id and action are required.' });
        }

        if (req.user.role !== 'admin') {
            const agentUuid = getStaffOwnBookingsFilter(req.user);
            if (!agentUuid) return res.status(403).json({ error: 'Permission denied' });
            const uniqueLeadIds = [...new Set(entries.map(e => e.lead_id))];
            const { data: leadRows } = await supabase
                .from('leads')
                .select('id, assigned_to')
                .in('id', uniqueLeadIds);
            const allowedIds = new Set((leadRows || []).filter(l => l.assigned_to === agentUuid).map(l => String(l.id)));
            if (uniqueLeadIds.some(id => !allowedIds.has(String(id)))) {
                return res.status(403).json({ error: 'Permission denied' });
            }
        }

        const { error } = await supabase
            .from('lead_history')
            .insert(entries);
        if (error) throw error;
        res.status(201).json({ success: true });
    } catch (err) {
        console.error('[POST /api/admin/leads-history Error]:', err);
        res.status(500).json({ error: 'Failed to save lead history.' });
    }
});

// Leads CRUD
app.get('/api/admin/leads', authenticateToken, async (req, res) => {
    try {
        const isAdmin = req.user.role === 'admin';
        const agentUuid = getStaffOwnBookingsFilter(req.user);
        if (!isAdmin && !agentUuid) {
            return res.json([]);
        }

        let allLeads = [];
        let page = 0;
        const PG_SIZE = 1000;
        const MAX_PAGES = 5; // Cap at 5000 leads to guarantee fast sub-second execution & prevent 504 timeouts
        while (page < MAX_PAGES) {
            let query = supabase.from('leads').select('*');
            if (!isAdmin) {
                query = query.eq('assigned_to', agentUuid);
            }
            const { data, error } = await query
                .order('created_at', { ascending: false })
                .range(page * PG_SIZE, (page + 1) * PG_SIZE - 1);
            if (error) throw error;
            if (!data || data.length === 0) break;
            allLeads = allLeads.concat(data);
            if (data.length < PG_SIZE) break;
            page++;
        }
        res.json(allLeads || []);
    } catch (err) {
        console.error('[GET /api/admin/leads Error]:', err);
        res.status(500).json({ error: 'Failed to load leads.' });
    }
});

app.get('/api/admin/leads/:id', authenticateToken, async (req, res) => {
    try {
        const { data, error } = await supabase.from('leads').select('*').eq('id', req.params.id).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ error: 'Lead not found' });
        if (req.user.role !== 'admin') {
            const agentUuid = getStaffOwnBookingsFilter(req.user);
            if (!agentUuid || data.assigned_to !== agentUuid) {
                return res.status(403).json({ error: 'Permission denied' });
            }
        }
        res.json(data);
    } catch (err) {
        console.error('[GET /api/admin/leads/:id Error]:', err);
        res.status(500).json({ error: 'Failed to load lead.' });
    }
});

app.post('/api/admin/leads', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const rawItems = Array.isArray(req.body) ? req.body : [req.body];
        const items = rawItems
            .map(item => pickFields(item, ALLOWED_LEAD_ADMIN_FIELDS))
            .filter(o => Object.keys(o).length > 0);
        if (items.length === 0) {
            return res.status(400).json({ error: 'No valid lead fields provided.' });
        }
        const { error } = await supabase.from('leads').insert(items);
        if (error) throw error;
        res.status(201).json({ success: true });
    } catch (err) {
        console.error('[POST /api/admin/leads Error]:', err);
        res.status(500).json({ error: 'Failed to create lead.' });
    }
});

app.put('/api/admin/leads/:id', authenticateToken, async (req, res) => {
    try {
        const isAdmin = req.user.role === 'admin';
        const { data: existingLead, error: fetchErr } = await supabase
            .from('leads')
            .select('assigned_to')
            .eq('id', req.params.id)
            .maybeSingle();
        if (fetchErr) throw fetchErr;
        if (!existingLead) {
            return res.status(404).json({ error: 'Lead not found' });
        }
        if (!isAdmin) {
            const agentUuid = getStaffOwnBookingsFilter(req.user);
            if (!agentUuid || existingLead.assigned_to !== agentUuid) {
                return res.status(403).json({ error: 'Permission denied' });
            }
        }

        const safeUpdate = pickFields(
            req.body,
            isAdmin ? ALLOWED_LEAD_ADMIN_FIELDS : ALLOWED_LEAD_STAFF_FIELDS
        );
        if (Object.keys(safeUpdate).length === 0) {
            return res.status(400).json({ error: 'No updatable lead fields provided.' });
        }

        const { error } = await supabase.from('leads').update(safeUpdate).eq('id', req.params.id);
        if (error) throw error;

        // ── Auto-create Booking when lead is marked as "Booking confirmed" ──────
        // If the update sets final_status to "Booking confirmed", automatically
        // create a record in the bookings table (if one doesn't already exist).
        if (safeUpdate.final_status === 'Booking confirmed') {
            try {
                // Check if a booking already exists for this lead
                const { data: existingBooking } = await supabase
                    .from('bookings')
                    .select('id')
                    .eq('lead_id', req.params.id)
                    .maybeSingle();

                if (!existingBooking) {
                    // Fetch full lead data to build the booking record
                    const { data: fullLead } = await supabase
                        .from('leads')
                        .select('*')
                        .eq('id', req.params.id)
                        .single();

                    if (fullLead) {
                        // Generate booking ID: RY-YYYY-<3-letter name>-<3-digit random>
                        const year = new Date().getFullYear();
                        const namePrefix = (fullLead.name || 'UNK').replace(/\s+/g, '').substring(0, 3).toUpperCase();
                        const { data: allIds } = await supabase.from('bookings').select('booking_id');
                        const usedSuffixes = (allIds || [])
                            .map(b => b.booking_id)
                            .filter(id => id && id.includes(`-${namePrefix}-`))
                            .map(id => parseInt(id.split('-').pop()))
                            .filter(n => !isNaN(n));
                        let suffix = Math.floor(100 + Math.random() * 900);
                        let attempts = 0;
                        while (usedSuffixes.includes(suffix) && attempts < 50) {
                            suffix = Math.floor(100 + Math.random() * 900);
                            attempts++;
                        }
                        const bookingId = `RY-${year}-${namePrefix}-${suffix}`;

                        // Use sanitized updated fields if present, else fallback to fullLead
                        const mergedLead = { ...fullLead, ...safeUpdate };

                        // Infer travel date from remarks if missing, otherwise fallback to today
                        const inferredTravelDate = mergedLead.travel_date || (function (text) {
                            if (!text || typeof text !== 'string') return null;
                            const isoMatch = text.match(/\b(202\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/);
                            if (isoMatch) return isoMatch[0];
                            const ddmmyyyy = text.match(/\b([0-2]?\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](202\d)\b/);
                            if (ddmmyyyy) return `${ddmmyyyy[3]}-${ddmmyyyy[2].padStart(2, '0')}-${ddmmyyyy[1].padStart(2, '0')}`;
                            const months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
                            const named = text.match(/\b([0-2]?\d|3[01])(?:st|nd|rd|th)?\s+([a-zA-Z]{3,9})(?:\s+(202\d))?\b/i);
                            if (named) {
                                const m = months[named[2].toLowerCase().slice(0, 3)];
                                if (m) return `${named[3] || new Date().getFullYear()}-${m}-${named[1].padStart(2, '0')}`;
                            }
                            return null;
                        })(mergedLead.remarks || mergedLead.notes);

                        const bookingData = {
                            booking_id: bookingId,
                            lead_id: req.params.id,
                            name: mergedLead.name || '',
                            phone: mergedLead.phone || '',
                            email: mergedLead.email || '',
                            package_name: mergedLead.destination || 'Confirmed Lead Booking',
                            destination: mergedLead.destination || null,
                            travel_date: inferredTravelDate || new Date().toISOString().split('T')[0],
                            travelers: String(mergedLead.travelers || 1),
                            message: mergedLead.remarks || '',
                            user_id: mergedLead.assigned_to || null,
                            assigned_to: mergedLead.assigned_to || null,
                        };

                        const { error: bookingErr } = await supabase.from('bookings').insert(bookingData);
                        if (bookingErr) {
                            console.warn('[Auto-Booking] Failed to create booking for lead', req.params.id, ':', bookingErr.message);
                        } else {
                            console.log(`[Auto-Booking] Created booking ${bookingId} for lead ${req.params.id} (${fullLead.name})`);
                        }
                    }
                }
            } catch (autoBookErr) {
                // Non-fatal — lead update already succeeded, just log the auto-booking failure
                console.warn('[Auto-Booking] Error during auto-booking creation:', autoBookErr.message);
            }
        }
        // ── End Auto-Booking ────────────────────────────────────────────────────

        res.json({ success: true });
    } catch (err) {
        console.error('[PUT /api/admin/leads/:id Error]:', err);
        res.status(500).json({ error: 'Failed to update lead.' });
    }
});

app.delete('/api/admin/leads/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { error } = await supabase.from('leads').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// REMINDERS API ENDPOINTS
// ==========================================
const REMINDERS_FILE = path.join(__dirname, 'reminders.json');

function getLocalReminders() {
    try {
        if (fs.existsSync(REMINDERS_FILE)) {
            return JSON.parse(fs.readFileSync(REMINDERS_FILE, 'utf8'));
        }
    } catch (e) {
        console.error('Error reading local reminders:', e);
    }
    return [];
}

function saveLocalReminders(list) {
    try {
        fs.writeFileSync(REMINDERS_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (e) {
        console.error('Error writing local reminders:', e);
    }
}

const ALLOWED_REMINDER_FIELDS = ['note', 'due_date', 'due_time', 'priority', 'status', 'assigned_to', 'lead_id', 'lead_name', 'lead_phone'];

function canAccessReminder(reminder, user) {
    if (!reminder) return false;
    if (user.role === 'admin') return true;
    const agentUuid = getStaffOwnBookingsFilter(user);
    return (agentUuid && reminder.assigned_to === agentUuid) || (user.username && reminder.created_by === user.username);
}

app.get('/api/admin/reminders', authenticateToken, async (req, res) => {
    try {
        const isAdmin = req.user.role === 'admin';
        const agentUuid = getStaffOwnBookingsFilter(req.user);

        if (supabase) {
            let query = supabase.from('reminders').select('*');
            if (!isAdmin) {
                if (agentUuid) {
                    query = query.or(`assigned_to.eq.${agentUuid},created_by.eq.${req.user.username}`);
                } else {
                    query = query.eq('created_by', req.user.username || '__none__');
                }
            }
            const { data, error } = await query.order('due_date', { ascending: true });
            if (!error && data) {
                return res.json(data);
            }
        }

        // Fallback local store if Supabase table does not exist
        let list = getLocalReminders();
        if (!isAdmin) {
            list = list.filter(r => canAccessReminder(r, req.user));
        }
        res.json(list);
    } catch (err) {
        console.error('GET Reminders Error:', err);
        let list = getLocalReminders();
        if (req.user.role !== 'admin') {
            list = list.filter(r => canAccessReminder(r, req.user));
        }
        res.json(list);
    }
});

app.post('/api/admin/reminders', authenticateToken, async (req, res) => {
    try {
        const item = Array.isArray(req.body) ? req.body[0] : (req.body || {});
        const isAdmin = req.user.role === 'admin';
        const assignedTo = isAdmin
            ? (item.assigned_to || null)
            : (getStaffOwnBookingsFilter(req.user) || null);

        if (!isAdmin && item.lead_id && supabase) {
            const agentUuid = getStaffOwnBookingsFilter(req.user);
            const { data: leadRow } = await supabase.from('leads').select('assigned_to').eq('id', item.lead_id).maybeSingle();
            if (leadRow && (!agentUuid || leadRow.assigned_to !== agentUuid)) {
                return res.status(403).json({ error: 'Permission denied' });
            }
        }

        const newItem = {
            id: `rem_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            lead_id: item.lead_id || null,
            lead_name: String(item.lead_name || 'General').slice(0, 120),
            lead_phone: String(item.lead_phone || '').slice(0, 32),
            note: String(item.note || '').slice(0, 500),
            due_date: item.due_date || new Date().toISOString().split('T')[0],
            due_time: item.due_time || '10:00',
            priority: ['High', 'Medium', 'Low', 'Normal'].includes(item.priority) ? item.priority : 'Medium',
            assigned_to: assignedTo,
            status: ['Pending', 'Completed'].includes(item.status) ? item.status : 'Pending',
            created_by: req.user.username || 'staff',
            created_at: new Date().toISOString()
        };

        if (supabase) {
            try {
                const { error: insErr } = await supabase.from('reminders').insert([newItem]);
                if (insErr) console.warn('Supabase reminders insert failed, saving locally:', insErr.message);
            } catch (e) {
                console.warn('Supabase reminders insert failed, saving locally:', e.message);
            }
        }

        const list = getLocalReminders();
        list.unshift(newItem);
        saveLocalReminders(list);

        // Also log history entry for lead if lead_id exists
        if (newItem.lead_id && supabase) {
            try {
                const { error: hErr } = await supabase.from('lead_history').insert([{
                    lead_id: newItem.lead_id,
                    action: `⏰ Follow-up Reminder set for ${newItem.due_date} ${newItem.due_time}: "${newItem.note}" by ${req.user.username}`
                }]);
                if (hErr) console.warn('History log for reminder failed:', hErr.message);
            } catch (e) {
                console.warn('History log for reminder failed:', e.message);
            }
        }

        res.status(201).json(newItem);
    } catch (err) {
        console.error('POST Reminder Error:', err);
        res.status(500).json({ error: 'Failed to create reminder.' });
    }
});

app.put('/api/admin/reminders/:id', authenticateToken, async (req, res) => {
    try {
        const id = req.params.id;
        const isAdmin = req.user.role === 'admin';
        const list = getLocalReminders();
        const localIndex = list.findIndex(r => r.id === id || String(r.id) === String(id));
        let existingReminder = localIndex !== -1 ? list[localIndex] : null;

        if (supabase) {
            try {
                const { data: dbRem } = await supabase.from('reminders').select('*').eq('id', id).maybeSingle();
                if (dbRem) existingReminder = dbRem;
            } catch (e) { }
        }

        if (!existingReminder) {
            return res.status(404).json({ error: 'Reminder not found' });
        }
        if (!canAccessReminder(existingReminder, req.user)) {
            return res.status(403).json({ error: 'Permission denied' });
        }

        const updates = pickFields(req.body, ALLOWED_REMINDER_FIELDS);
        if (!isAdmin) {
            delete updates.assigned_to;
        }
        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ error: 'No valid update fields provided.' });
        }

        if (supabase) {
            try {
                const { error: updErr } = await supabase.from('reminders').update(updates).eq('id', id);
                if (updErr) console.warn('Supabase reminders update failed:', updErr.message);
            } catch (e) { }
        }

        if (localIndex !== -1) {
            list[localIndex] = { ...list[localIndex], ...updates };
            saveLocalReminders(list);

            if (updates.status === 'Completed' && list[localIndex].lead_id && supabase) {
                try {
                    const { error: hErr } = await supabase.from('lead_history').insert([{
                        lead_id: list[localIndex].lead_id,
                        action: `✅ Follow-up Reminder completed: "${list[localIndex].note}" by ${req.user.username}`
                    }]);
                    if (hErr) console.warn('History log for reminder completion failed:', hErr.message);
                } catch (e) { }
            }
        }

        res.json({ success: true });
    } catch (err) {
        console.error('PUT Reminder Error:', err);
        res.status(500).json({ error: 'Failed to update reminder.' });
    }
});

app.delete('/api/admin/reminders/:id', authenticateToken, async (req, res) => {
    try {
        const id = req.params.id;
        let list = getLocalReminders();
        let existingReminder = list.find(r => r.id === id || String(r.id) === String(id)) || null;

        if (supabase) {
            try {
                const { data: dbRem } = await supabase.from('reminders').select('*').eq('id', id).maybeSingle();
                if (dbRem) existingReminder = dbRem;
            } catch (e) { }
        }

        if (!existingReminder) {
            return res.status(404).json({ error: 'Reminder not found' });
        }
        if (!canAccessReminder(existingReminder, req.user)) {
            return res.status(403).json({ error: 'Permission denied' });
        }

        if (supabase) {
            try {
                const { error: delErr } = await supabase.from('reminders').delete().eq('id', id);
                if (delErr) console.warn('Supabase reminders delete failed:', delErr.message);
            } catch (e) { }
        }

        list = list.filter(r => r.id !== id && String(r.id) !== String(id));
        saveLocalReminders(list);

        res.json({ success: true });
    } catch (err) {
        console.error('DELETE Reminder Error:', err);
        res.status(500).json({ error: 'Failed to delete reminder.' });
    }
});

// Users/Assignees Mapping (admin only)
app.get('/api/admin/users', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { data, error } = await supabase.from('users_view').select('*');
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/users Error]:', err);
        res.status(500).json({ error: 'Failed to load users.' });
    }
});

// Custom Requests CRUD
app.get('/api/admin/custom-requests', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { data, error } = await supabase.from('custom_requests').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/custom-requests Error]:', err);
        res.status(500).json({ error: 'Failed to load custom requests.' });
    }
});

app.delete('/api/admin/custom-requests/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { error } = await supabase.from('custom_requests').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        console.error('[DELETE /api/admin/custom-requests Error]:', err);
        res.status(500).json({ error: 'Failed to delete custom request.' });
    }
});

// Discount Registrations CRUD
app.get('/api/admin/discount-registrations', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { data, error } = await supabase.from('discount_registrations').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/discount-registrations Error]:', err);
        res.status(500).json({ error: 'Failed to load discount registrations.' });
    }
});

app.delete('/api/admin/discount-registrations/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { error } = await supabase.from('discount_registrations').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        console.error('[DELETE /api/admin/discount-registrations Error]:', err);
        res.status(500).json({ error: 'Failed to delete discount registration.' });
    }
});

// Blogs CRUD
const ALLOWED_BLOG_FIELDS = ['title', 'author', 'content', 'image_url', 'slug', 'meta_description'];

app.get('/api/admin/blogs', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const { data, error } = await supabase.from('blogs').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/blogs Error]:', err);
        res.status(500).json({ error: 'Failed to load blogs.' });
    }
});

app.post('/api/admin/blogs', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const rawList = Array.isArray(req.body) ? req.body : [req.body];
        const blogsToInsert = rawList.map(b => {
            const clean = pickFields(b, ALLOWED_BLOG_FIELDS);
            if (clean.content) clean.content = sanitizeBlogHtml(clean.content);
            if (clean.slug) clean.slug = sanitizeSlugStrict(clean.slug) || slugify(clean.title || 'article');
            return clean;
        }).filter(b => b.title);

        if (blogsToInsert.length === 0) {
            return res.status(400).json({ error: 'Blog title and valid fields are required.' });
        }

        const { data, error } = await supabase.from('blogs').insert(blogsToInsert).select();
        if (error) throw error;
        res.status(201).json(data || { success: true });
        // Ping Bing/ChatGPT IndexNow for instant indexing of newly published blog(s)
        if (data && data.length > 0) {
            const urls = data
                .filter(b => b.slug)
                .map(b => `https://rudraanshyatra.com/blog/${sanitizeSlugStrict(b.slug)}`);
            if (urls.length > 0) {
                urls.push('https://rudraanshyatra.com/blogs');
                pingIndexNow(urls).catch(() => { });
            }
        }
    } catch (err) {
        console.error('[POST /api/admin/blogs Error]:', err);
        res.status(500).json({ error: 'Failed to save blog article.' });
    }
});

app.put('/api/admin/blogs/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const safeBlog = pickFields(req.body, ALLOWED_BLOG_FIELDS);
        if (safeBlog.content) safeBlog.content = sanitizeBlogHtml(safeBlog.content);
        if (safeBlog.slug) safeBlog.slug = sanitizeSlugStrict(safeBlog.slug) || slugify(safeBlog.title || 'article');
        if (Object.keys(safeBlog).length === 0) {
            return res.status(400).json({ error: 'No valid blog fields provided.' });
        }

        const { data, error } = await supabase.from('blogs').update(safeBlog).eq('id', req.params.id).select();
        if (error) throw error;
        res.json(data || { success: true });
        // Ping Bing/ChatGPT IndexNow for instant re-indexing of updated blog
        if (data && data.length > 0 && data[0].slug) {
            pingIndexNow([
                `https://rudraanshyatra.com/blog/${sanitizeSlugStrict(data[0].slug)}`,
                'https://rudraanshyatra.com/blogs'
            ]).catch(() => { });
        }
    } catch (err) {
        console.error('[PUT /api/admin/blogs Error]:', err);
        res.status(500).json({ error: 'Failed to update blog article.' });
    }
});

app.delete('/api/admin/blogs/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const { error } = await supabase.from('blogs').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        console.error('[DELETE /api/admin/blogs Error]:', err);
        res.status(500).json({ error: 'Failed to delete blog article.' });
    }
});

// Gallery CRUD
const ALLOWED_GALLERY_FIELDS = ['image_url', 'caption', 'category'];

app.get('/api/admin/gallery', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const { data, error } = await supabase.from('gallery').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/gallery Error]:', err);
        res.status(500).json({ error: 'Failed to load gallery.' });
    }
});

app.post('/api/admin/gallery', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const rawItems = Array.isArray(req.body) ? req.body : [req.body];
        const itemsToInsert = rawItems
            .map(i => {
                const clean = pickFields(i, ALLOWED_GALLERY_FIELDS);
                if (clean.image_url) {
                    const safe = sanitizeImageUrl(String(clean.image_url).trim(), '');
                    clean.image_url = safe ? safe.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'") : '';
                }
                return clean;
            })
            .filter(i => i.image_url);
        if (itemsToInsert.length === 0) {
            return res.status(400).json({ error: 'image_url is required.' });
        }
        const { data, error } = await supabase.from('gallery').insert(itemsToInsert).select();
        if (error) throw error;
        res.status(201).json(data || { success: true });
    } catch (err) {
        console.error('[POST /api/admin/gallery Error]:', err);
        res.status(500).json({ error: 'Failed to save gallery item.' });
    }
});

app.put('/api/admin/gallery/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const safeGallery = pickFields(req.body, ALLOWED_GALLERY_FIELDS);
        if (safeGallery.image_url !== undefined) {
            const safe = sanitizeImageUrl(String(safeGallery.image_url).trim(), '');
            if (!safe) {
                return res.status(400).json({ error: 'Invalid gallery image URL.' });
            }
            safeGallery.image_url = safe.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'");
        }
        if (Object.keys(safeGallery).length === 0) {
            return res.status(400).json({ error: 'No valid gallery fields provided.' });
        }
        const { data, error } = await supabase.from('gallery').update(safeGallery).eq('id', req.params.id).select();
        if (error) throw error;
        res.json(data || { success: true });
    } catch (err) {
        console.error('[PUT /api/admin/gallery Error]:', err);
        res.status(500).json({ error: 'Failed to update gallery item.' });
    }
});

app.delete('/api/admin/gallery/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) return res.status(500).json({ error: 'Database service unavailable' });
        const { error } = await supabase.from('gallery').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        console.error('[DELETE /api/admin/gallery Error]:', err);
        res.status(500).json({ error: 'Failed to delete gallery item.' });
    }
});

// Get currently logged-in user profile (accessible by all authenticated staff/admins)
app.get('/api/admin/profile', authenticateToken, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const { data, error } = await supabase
            .from('staff_credentials')
            .select('id, username, role, uuid_mapping, name, phone, email, designation, photo')
            .eq('id', req.user.id)
            .maybeSingle();

        if (error) throw error;
        if (!data) return res.status(404).json({ error: 'Profile not found' });

        res.json({ ...data, passcode: '********' });
    } catch (err) {
        console.error('[GET /api/admin/profile Error]:', err);
        res.status(500).json({ error: 'Failed to load profile.' });
    }
});

// Staff/User mapping endpoint (safe for all authenticated staff/admins to map names)
app.get('/api/admin/staff-mapping', authenticateToken, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const { data, error } = await supabase
            .from('staff_credentials')
            .select('id, username, uuid_mapping, designation, photo, name')
            .order('username', { ascending: true });

        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('[GET /api/admin/staff-mapping Error]:', err);
        res.status(500).json({ error: 'Failed to load staff mapping.' });
    }
});

// Credentials CRUD (Admin-only list/create/delete; masked passcode on list)
const ALLOWED_CREDENTIAL_ADMIN_FIELDS = ['username', 'passcode', 'role', 'uuid_mapping', 'name', 'phone', 'email', 'designation', 'photo'];
const ALLOWED_CREDENTIAL_SELF_FIELDS = ['passcode', 'name', 'phone', 'email', 'photo'];

app.get('/api/admin/credentials', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const { data, error } = await supabase
            .from('staff_credentials')
            .select('id, username, role, uuid_mapping, name, phone, email, designation, photo')
            .order('username', { ascending: true });
        if (error) throw error;
        const safeRows = (data || []).map(row => ({
            ...row,
            role: String(row.role || 'staff').toLowerCase().trim() === 'admin' ? 'admin' : 'staff',
            passcode: '********',
            is_hashed: true
        }));
        res.json(safeRows);
    } catch (err) {
        console.error('[GET /api/admin/credentials Error]:', err);
        res.status(500).json({ error: 'Failed to load credentials.' });
    }
});

app.post('/api/admin/credentials', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const rawPayload = Array.isArray(req.body) ? req.body[0] : req.body;
        const credentialData = pickFields(rawPayload, ALLOWED_CREDENTIAL_ADMIN_FIELDS);
        if (!credentialData.username || !credentialData.passcode) {
            return res.status(400).json({ error: 'Username and passcode are required.' });
        }
        const cleanPass = String(credentialData.passcode).trim();
        if (cleanPass.length < 6) {
            return res.status(400).json({ error: 'Passcode must be at least 6 characters.' });
        }
        credentialData.username = String(credentialData.username).trim().toLowerCase().slice(0, 64);
        credentialData.role = String(credentialData.role || 'staff').toLowerCase().trim() === 'admin' ? 'admin' : 'staff';
        if (credentialData.uuid_mapping === '') {
            credentialData.uuid_mapping = null;
        }
        credentialData.passcode = await bcrypt.hash(cleanPass, 12);

        const { error } = await supabase.from('staff_credentials').insert([credentialData]);
        if (error) throw error;
        res.status(201).json({ success: true });
    } catch (err) {
        console.error('[POST /api/admin/credentials Error]:', err);
        if (err && (err.code === '23505' || String(err.message || '').toLowerCase().includes('duplicate'))) {
            return res.status(409).json({ error: 'Username already exists.' });
        }
        res.status(500).json({ error: 'Failed to create credential.' });
    }
});

app.put('/api/admin/credentials/:id', authenticateToken, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const isSelf = String(req.user.id) === String(req.params.id);
        const isAdmin = req.user.role === 'admin';
        if (!isSelf && !isAdmin) {
            return res.status(403).json({ error: 'Permission denied' });
        }

        const updates = pickFields(
            req.body,
            isAdmin ? ALLOWED_CREDENTIAL_ADMIN_FIELDS : ALLOWED_CREDENTIAL_SELF_FIELDS
        );

        if (isAdmin && updates.role !== undefined) {
            updates.role = String(updates.role || 'staff').toLowerCase().trim() === 'admin' ? 'admin' : 'staff';
        }
        if (isAdmin && updates.username !== undefined) {
            updates.username = String(updates.username).trim().toLowerCase().slice(0, 64);
        }
        if (updates.uuid_mapping === '') {
            updates.uuid_mapping = null;
        }

        if (updates.passcode === '********' || !updates.passcode) {
            delete updates.passcode;
        } else {
            const rawPass = String(updates.passcode).trim();
            if (rawPass.length < 6) {
                return res.status(400).json({ error: 'Passcode must be at least 6 characters.' });
            }
            updates.passcode = await bcrypt.hash(rawPass, 12);
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ error: 'No valid credential fields provided.' });
        }

        const { error } = await supabase.from('staff_credentials').update(updates).eq('id', req.params.id);
        if (error) throw error;
        invalidateAuthUserCache(req.params.id);
        res.json({ success: true });
    } catch (err) {
        console.error('[PUT /api/admin/credentials Error]:', err);
        if (err && (err.code === '23505' || String(err.message || '').toLowerCase().includes('duplicate'))) {
            return res.status(409).json({ error: 'Username already exists.' });
        }
        res.status(500).json({ error: 'Failed to update credential.' });
    }
});

app.delete('/api/admin/credentials/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        if (String(req.user.id) === String(req.params.id)) {
            return res.status(400).json({ error: 'You cannot delete your own active administrator account.' });
        }
        const { error } = await supabase.from('staff_credentials').delete().eq('id', req.params.id);
        if (error) throw error;
        invalidateAuthUserCache(req.params.id);
        res.json({ success: true });
    } catch (err) {
        console.error('[DELETE /api/admin/credentials Error]:', err);
        res.status(500).json({ error: 'Failed to delete credential.' });
    }
});

// Secure image upload streaming endpoint (validated MIME + magic bytes + allowlisted bucket/folder)
app.post('/api/admin/upload', authenticateToken, upload.single('file'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file provided' });
    }

    const mime = String(req.file.mimetype || '').toLowerCase();
    const fileExt = ALLOWED_IMAGE_MIMES.get(mime);
    if (!fileExt || !hasValidImageSignature(req.file.buffer, mime)) {
        return res.status(400).json({ error: 'Invalid or unsupported image file. Allowed types: JPG, PNG, WebP, GIF.' });
    }

    const requestedBucket = String(req.body.bucket || 'blog-images').trim();
    if (!ALLOWED_UPLOAD_BUCKETS.has(requestedBucket)) {
        return res.status(400).json({ error: 'Invalid storage bucket.' });
    }

    const rawFolder = String(req.body.folder || '').trim();
    const safeFolder = rawFolder.replace(/[^a-zA-Z0-9_-]/g, '');
    const folderPrefix = safeFolder ? `${safeFolder}/` : '';
    const fileName = `${folderPrefix}file_${Date.now()}_${Math.floor(Math.random() * 1000)}.${fileExt}`;

    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }

        const { error } = await supabase.storage
            .from(requestedBucket)
            .upload(fileName, req.file.buffer, {
                contentType: mime,
                cacheControl: '3600',
                upsert: false
            });

        if (error) throw error;

        const { data: urlData } = supabase.storage
            .from(requestedBucket)
            .getPublicUrl(fileName);

        res.json({ publicUrl: urlData.publicUrl });
    } catch (err) {
        console.error('File upload error:', err);
        res.status(500).json({ error: 'File upload failed.' });
    }
});

// ==========================================
// BILLING & PAYMENT TRACKING API ENDPOINTS (Admin Only)
// ==========================================
const ALLOWED_BILL_FIELDS = [
    'booking_id', 'booking_uuid', 'customer_name', 'customer_phone', 'customer_email',
    'group_size', 'tour_start_date', 'package_name', 'pickup_point', 'total_package_amount',
    'discount', 'payments_received', 'balance_remaining', 'payment_status'
];

// 1. Fetch all billing records with optional search & status filter
app.get('/api/billing', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const { search, status } = req.query;
        let query = supabase.from('booking_bills').select('*');

        if (status && status !== 'All') {
            query = query.eq('payment_status', status);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) throw error;

        let result = data || [];
        if (search) {
            const term = search.toLowerCase().trim();
            result = result.filter(bill =>
                (bill.customer_name || '').toLowerCase().includes(term) ||
                (bill.booking_id || '').toLowerCase().includes(term)
            );
        }

        res.json(result);
    } catch (err) {
        console.error('API GET Billing Error:', err);
        res.status(500).json({ error: 'Failed to load billing records.' });
    }
});

async function syncBookingFieldsFromBill(bookingId, bkSync) {
    if (!supabase || !bookingId || !bkSync || Object.keys(bkSync).length === 0) return;
    try {
        const { error } = await supabase.from('bookings').update(bkSync).eq('booking_id', bookingId);
        if (error && hasMissingBookingSchemaColumn(error)) {
            const { data: curRow } = await supabase.from('bookings').select('id, message').eq('booking_id', bookingId).maybeSingle();
            if (curRow) {
                const safeSync = buildSchemaSafeBookingRecord(bkSync, curRow.message, error);
                if (Object.keys(safeSync).length > 0) {
                    await supabase.from('bookings').update(safeSync).eq('id', curRow.id);
                }
            }
        }
    } catch (e) {
        console.warn('[Sync Bill -> Booking Warning]:', e.message);
    }
}

// 2. Create a new billing record (Admin Only)
app.post('/api/billing', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }

        // Support direct table insert format with strict sanitization & amount validation
        let directBills = null;
        if (Array.isArray(req.body)) {
            directBills = req.body;
        } else if (req.body && req.body.booking_id) {
            directBills = [req.body];
        }

        if (directBills && directBills.length > 0) {
            const sanitizedBills = [];
            for (const raw of directBills) {
                const bill = pickFields(raw, ALLOWED_BILL_FIELDS);
                const gross = parseFloat(bill.total_package_amount);
                const disc = parseFloat(bill.discount || 0);
                if (isNaN(gross) || gross <= 0 || isNaN(disc) || disc < 0 || disc > gross) {
                    return res.status(400).json({ error: 'Invalid total_package_amount or discount value.' });
                }
                const payments = Array.isArray(bill.payments_received)
                    ? bill.payments_received.filter(p => p && parseFloat(p.amountPaid) > 0)
                    : [];
                const paid = payments.reduce((sum, p) => sum + parseFloat(p.amountPaid), 0);
                const net = Math.max(0, gross - disc);
                bill.total_package_amount = gross;
                bill.discount = disc;
                bill.payments_received = payments;
                bill.balance_remaining = bill.payment_status === 'Cancelled' ? 0 : Math.max(0, net - paid);
                sanitizedBills.push(bill);
            }

            const { data, error } = await supabase
                .from('booking_bills')
                .insert(sanitizedBills)
                .select();
            if (error) throw error;

            // Sync date, travelers, pickup point to bookings table
            for (const b of sanitizedBills) {
                if (b.booking_id) {
                    const bkSync = {};
                    if (b.tour_start_date) bkSync.travel_date = b.tour_start_date;
                    if (b.group_size) bkSync.travelers = String(b.group_size);
                    if (b.pickup_point) bkSync.pickup_point = b.pickup_point;
                    await syncBookingFieldsFromBill(b.booking_id, bkSync);
                }
            }

            return res.status(201).json(data);
        }

        const {
            bookingId,
            customerDetails,
            packageName,
            totalPackageAmount,
            initialPayment
        } = req.body;

        if (!bookingId || !customerDetails || !packageName || !totalPackageAmount) {
            return res.status(400).json({ error: 'Missing required billing fields' });
        }

        const amount = parseFloat(totalPackageAmount);
        if (isNaN(amount) || amount <= 0) {
            return res.status(400).json({ error: 'Invalid total package amount' });
        }

        let payments = [];
        if (initialPayment && parseFloat(initialPayment.amountPaid) > 0) {
            const initialAmount = parseFloat(initialPayment.amountPaid);
            const receiptId = 'REC-' + Date.now() + Math.floor(Math.random() * 10);
            payments.push({
                receiptId,
                amountPaid: initialAmount,
                date: new Date().toISOString().split('T')[0],
                paymentMode: initialPayment.paymentMode || 'UPI',
                paymentType: initialPayment.paymentType || 'Token Advance'
            });
        }

        const totalPaid = payments.reduce((sum, p) => sum + p.amountPaid, 0);
        const balanceRemaining = Math.max(0, amount - totalPaid);

        let paymentStatus = 'Pending';
        if (totalPaid > 0) {
            paymentStatus = totalPaid >= amount ? 'Fully Paid' : 'Partially Paid';
        }

        const newBill = {
            booking_id: bookingId,
            customer_name: customerDetails.name,
            customer_phone: customerDetails.phone,
            customer_email: customerDetails.email || '',
            group_size: parseInt(customerDetails.groupSize, 10) || 1,
            tour_start_date: customerDetails.tourStartDate,
            package_name: packageName,
            total_package_amount: amount,
            payments_received: payments,
            balance_remaining: balanceRemaining,
            payment_status: paymentStatus
        };

        const { data, error } = await supabase
            .from('booking_bills')
            .insert([newBill])
            .select()
            .single();

        if (error) throw error;

        // Sync tour date, group size, pickup to bookings table
        if (bookingId) {
            const bkSync = {};
            if (customerDetails.tourStartDate) bkSync.travel_date = customerDetails.tourStartDate;
            if (customerDetails.groupSize) bkSync.travelers = String(customerDetails.groupSize);
            if (customerDetails.pickupPoint) bkSync.pickup_point = customerDetails.pickupPoint;
            await syncBookingFieldsFromBill(bookingId, bkSync);
        }

        res.status(201).json(data);
    } catch (err) {
        console.error('API POST Billing Error:', err);
        res.status(500).json({ error: 'Failed to create billing record.' });
    }
});

// 2b. Update an existing billing record by id or booking_id (Admin Only)
async function handleBillingUpdate(req, res, targetFilter) {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const rawBody = Array.isArray(req.body) ? req.body[0] : req.body;
        const updates = pickFields(rawBody, ALLOWED_BILL_FIELDS);
        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ error: 'No valid billing fields provided.' });
        }

        if (updates.total_package_amount !== undefined) {
            const gross = parseFloat(updates.total_package_amount);
            if (isNaN(gross) || gross <= 0) {
                return res.status(400).json({ error: 'Invalid total_package_amount value.' });
            }
            updates.total_package_amount = gross;
        }
        if (updates.discount !== undefined) {
            const disc = parseFloat(updates.discount || 0);
            if (isNaN(disc) || disc < 0) {
                return res.status(400).json({ error: 'Invalid discount value.' });
            }
            updates.discount = disc;
        }
        if (updates.group_size !== undefined) {
            const gs = parseInt(updates.group_size, 10);
            if (!isNaN(gs) && gs > 0) updates.group_size = gs;
        }
        if (updates.balance_remaining !== undefined) {
            const bal = parseFloat(updates.balance_remaining);
            if (isNaN(bal) || bal < 0) {
                return res.status(400).json({ error: 'Invalid balance_remaining value.' });
            }
            updates.balance_remaining = bal;
        }

        let lookup = supabase.from('booking_bills').select('*');
        if (targetFilter.id) {
            lookup = lookup.eq('id', targetFilter.id);
        } else if (targetFilter.booking_id) {
            lookup = lookup.eq('booking_id', targetFilter.booking_id);
        } else {
            return res.status(400).json({ error: 'Billing identifier required.' });
        }

        const { data: existingRows, error: fetchErr } = await lookup;
        if (fetchErr) throw fetchErr;
        if (!existingRows || existingRows.length === 0) {
            return targetFilter.id
                ? res.status(404).json({ error: 'Billing record not found' })
                : res.json([]);
        }

        let updateQuery = supabase.from('booking_bills').update(updates);
        if (targetFilter.id) {
            updateQuery = updateQuery.eq('id', targetFilter.id);
        } else {
            updateQuery = updateQuery.eq('booking_id', targetFilter.booking_id);
        }

        const { data: updatedRows, error: updErr } = await updateQuery.select();
        if (updErr) throw updErr;

        res.json(targetFilter.id ? (updatedRows && updatedRows[0]) || null : (updatedRows || []));
    } catch (err) {
        console.error('API PUT Billing Error:', err);
        res.status(500).json({ error: 'Failed to update billing record.' });
    }
}

app.put('/api/billing', authenticateToken, requireAdmin, async (req, res) => {
    const bookingId = req.query.booking_id || (req.body && req.body.booking_id);
    if (!bookingId) {
        return res.status(400).json({ error: 'booking_id query parameter is required.' });
    }
    return handleBillingUpdate(req, res, { booking_id: String(bookingId).trim() });
});

app.put('/api/billing/:id', authenticateToken, requireAdmin, async (req, res) => {
    return handleBillingUpdate(req, res, { id: req.params.id });
});

// 3. Log a new payment transaction on an existing bill (Admin Only)
app.post('/api/billing/:id/payment', authenticateToken, requireAdmin, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }

        const billId = req.params.id;
        const { amountPaid, paymentMode, paymentType } = req.body;

        const additionalPaid = parseFloat(amountPaid);
        if (isNaN(additionalPaid) || additionalPaid <= 0) {
            return res.status(400).json({ error: 'Invalid payment amount' });
        }

        const { data: bill, error: fetchErr } = await supabase
            .from('booking_bills')
            .select('*')
            .eq('id', billId)
            .single();

        if (fetchErr || !bill) {
            return res.status(404).json({ error: 'Billing record not found' });
        }

        if (bill.payment_status === 'Cancelled') {
            return res.status(400).json({ error: 'Cannot record payment on a cancelled booking bill.' });
        }

        const receiptId = 'REC-' + Date.now() + Math.floor(Math.random() * 10);
        const newPayment = {
            receiptId,
            amountPaid: additionalPaid,
            date: new Date().toISOString().split('T')[0],
            paymentMode: paymentMode || 'UPI',
            paymentType: paymentType || 'Second Installment'
        };

        const discount = Math.max(0, parseFloat(bill.discount || 0));
        const netAmount = Math.max(0, parseFloat(bill.total_package_amount || 0) - discount);
        const updatedPayments = [...(bill.payments_received || []), newPayment];
        const totalPaid = updatedPayments.reduce((sum, p) => sum + (parseFloat(p.amountPaid) || 0), 0);
        const newBalance = Math.max(0, netAmount - totalPaid);

        let newStatus = 'Pending';
        if (totalPaid > 0) {
            newStatus = totalPaid >= netAmount ? 'Fully Paid' : 'Partially Paid';
        }

        const { data: updatedBill, error: updateErr } = await supabase
            .from('booking_bills')
            .update({
                payments_received: updatedPayments,
                balance_remaining: newBalance,
                payment_status: newStatus
            })
            .eq('id', billId)
            .select()
            .single();

        if (updateErr) throw updateErr;

        // ─── Phase 2: Auto-complete Yatra trigger (server-side) ───────────────
        if (newStatus === 'Fully Paid' && bill.booking_id) {
            try {
                const { data: bookingRows } = await supabase
                    .from('bookings')
                    .select('*')
                    .eq('booking_id', bill.booking_id)
                    .limit(1);

                if (bookingRows && bookingRows.length > 0) {
                    const rawBooking = bookingRows[0];
                    const booking = enrichBookingYatraStatus(rawBooking);
                    const travelDate = booking.travel_date ? new Date(booking.travel_date) : null;
                    const today = new Date();
                    today.setHours(0, 0, 0, 0);

                    if (travelDate && travelDate < today && booking.yatra_status !== 'Yatra Completed') {
                        const compAt = new Date().toISOString();
                        const { error: autoErr } = await supabase
                            .from('bookings')
                            .update({
                                yatra_status: 'Yatra Completed',
                                completed_at: compAt
                            })
                            .eq('id', booking.id);

                        if (autoErr && (autoErr.message.includes('yatra_status') || autoErr.message.includes('completed_at'))) {
                            // Fallback to storing status tag in message field
                            let cleanMsg = (booking.message || '').replace(/\[YatraStatus:\s*[^\]]+\]\n?/gi, '').trim();
                            const statusTag = `[YatraStatus: Yatra Completed | CompletedAt: ${compAt}]`;
                            const newMsg = cleanMsg ? `${statusTag}\n${cleanMsg}` : statusTag;
                            await supabase.from('bookings').update({ message: newMsg }).eq('id', booking.id);
                            console.log(`[Auto-complete] Booking ${bill.booking_id} auto-marked via message fallback`);
                            updatedBill.yatra_auto_completed = true;
                        } else if (!autoErr) {
                            console.log(`[Auto-complete] Booking ${bill.booking_id} auto-marked as Yatra Completed`);
                            updatedBill.yatra_auto_completed = true;
                        }
                    }
                }
            } catch (autoEx) {
                // Non-critical — don't fail the payment response
                console.warn('[Auto-complete] Non-critical error:', autoEx.message);
            }
        }
        // ─────────────────────────────────────────────────────────────────────

        res.json(updatedBill);
    } catch (err) {
        console.error('API Add Payment Error:', err);
        res.status(500).json({ error: err.message });
    }
});

// 4. Generate non-GST Bill of Supply PDF using PDFKit (Admin JWT OR scoped signed receipt token)
app.get('/api/billing/:id/pdf', (req, res, next) => {
    if (typeof req.query.token === 'string' && req.query.token.trim()) {
        return next();
    }
    return authenticateToken(req, res, () => requireAdmin(req, res, next));
}, async (req, res) => {
    try {
        const receiptToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
        const authorizedViaAdmin = Boolean(req.user && req.user.role === 'admin');

        if (!authorizedViaAdmin && !receiptToken) {
            return res.status(401).send('Authentication required to download invoice');
        }

        const db = getSupabase();
        if (!db) {
            return res.status(500).send('Database service unavailable');
        }

        const billId = req.params.id;
        const { data: bill, error } = await db
            .from('booking_bills')
            .select('*')
            .eq('id', billId)
            .single();

        if (!authorizedViaAdmin) {
            if (error || !bill || !verifyPdfToken(receiptToken, bill.id, bill.booking_id)) {
                return res.status(403).send('Invalid or expired invoice access token');
            }
        } else if (error || !bill) {
            return res.status(404).send('Invoice not found');
        }

        const safeFileBookingId = String(bill.booking_id || 'Bill').replace(/[^a-zA-Z0-9_-]/g, '');
        const doc = new PDFDocument({ margin: 0, size: 'A4' });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => {
            const pdfBuffer = Buffer.concat(chunks);
            res.setHeader('Content-Disposition', `attachment; filename="Invoice_${safeFileBookingId}.pdf"`);
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Length', pdfBuffer.length);
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
            res.send(pdfBuffer);
        });

        // ─── DESIGN TOKENS ───────────────────────────────────────────────────
        const navy = '#0B1F3A';   // Deep navy – header bg, headings
        const gold = '#C9A84C';   // Rich gold – accents & highlights
        const goldLight = '#F5E9C8';   // Pale gold – balance-due box bg
        const white = '#FFFFFF';
        const ink = '#1A2742';   // Dark body text
        const slate = '#5A6A7E';   // Muted body text / labels
        const silver = '#E8EDF4';   // Light rule / row separator
        const rowAlt = '#F7F9FC';   // Alternating table row bg
        const redAccent = '#C0392B';   // Discount / negative amount
        const greenText = '#1A6B3A';   // Paid amounts

        const pageW = 595.28;
        const pageH = 841.89;
        const gutter = 40;
        const contentW = pageW - gutter * 2;

        // ─── HELPER FUNCTIONS ─────────────────────────────────────────────────
        const drawRoundRect = (x, y, w, h, r, fillColor, strokeColor, lineW = 0.75) => {
            doc.save();
            if (fillColor) doc.fillColor(fillColor);
            if (strokeColor) doc.strokeColor(strokeColor).lineWidth(lineW);
            doc.roundedRect(x, y, w, h, r);
            if (fillColor && strokeColor) doc.fillAndStroke();
            else if (fillColor) doc.fill();
            else if (strokeColor) doc.stroke();
            doc.restore();
        };

        const drawRect = (x, y, w, h, fillColor, strokeColor, lineW = 0.75) => {
            doc.save();
            if (fillColor) doc.fillColor(fillColor);
            if (strokeColor) doc.strokeColor(strokeColor).lineWidth(lineW);
            doc.rect(x, y, w, h);
            if (fillColor && strokeColor) doc.fillAndStroke();
            else if (fillColor) doc.fill();
            else if (strokeColor) doc.stroke();
            doc.restore();
        };

        const hrLine = (y, color = silver, lw = 0.75) => {
            doc.moveTo(gutter, y).lineTo(pageW - gutter, y)
                .strokeColor(color).lineWidth(lw).stroke();
        };

        const fmt = (num, decimals = 2) =>
            parseFloat(num || 0).toLocaleString('en-IN', { minimumFractionDigits: decimals });

        // ─── 1. HEADER BAND ───────────────────────────────────────────────────
        const headerH = 115;
        drawRect(0, 0, pageW, headerH, navy, null);

        // Gold accent stripe at very top
        drawRect(0, 0, pageW, 4, gold, null);

        // Logo
        const logoPath = path.join(__dirname, 'assets/images/logo.png');
        try {
            if (fs.existsSync(logoPath)) {
                doc.image(logoPath, gutter, 18, { width: 60, height: 60 });
            }
        } catch (e) { /* skip */ }

        // Brand name
        doc.fillColor(white)
            .font('Helvetica-Bold')
            .fontSize(22)
            .text('RUDRAANSH YATRA', gutter + 72, 22);

        doc.fillColor(gold)
            .font('Helvetica-Oblique')
            .fontSize(10)
            .text('Connecting Souls to the Divine', gutter + 72, 47);

        // Tagline separator line
        doc.moveTo(gutter + 72, 62).lineTo(gutter + 72 + 170, 62)
            .strokeColor(gold).lineWidth(0.5).stroke();

        // Contact block on right
        doc.fillColor('#A8BBCF')
            .font('Helvetica')
            .fontSize(7.5)
            .text('1st Floor Above Maniram Punetha & Sons,', pageW - gutter - 220, 20, { align: 'right', width: 220 })
            .text('Simalgair Bazaar, Pithoragarh, Uttarakhand - 262501', pageW - gutter - 220, 31, { align: 'right', width: 220 });

        doc.fillColor(gold)
            .font('Helvetica-Bold')
            .fontSize(8)
            .text('+91 7617617651', pageW - gutter - 220, 46, { align: 'right', width: 220 })
            .fillColor('#A8BBCF')
            .font('Helvetica')
            .fontSize(7.5)
            .text('info@rudraanshyatra.com', pageW - gutter - 220, 57, { align: 'right', width: 220 })
            .text('www.rudraanshyatra.com', pageW - gutter - 220, 68, { align: 'right', width: 220 });

        // Invoice type badge bottom of header
        doc.save();
        doc.roundedRect(gutter, 82, 175, 20, 4).fillColor('#1D3557').fill();
        doc.restore();
        doc.fillColor(gold)
            .font('Helvetica-Bold')
            .fontSize(8)
            .text('BILL OF SUPPLY  ·  NON-GST INVOICE', gutter + 8, 87.5);

        // Invoice number & date on right side of header bar
        doc.fillColor('#A8BBCF')
            .font('Helvetica')
            .fontSize(7.5)
            .text(`Invoice No: BILL-${bill.booking_id}`, pageW - gutter - 220, 82, { align: 'right', width: 220 })
            .text(`Invoice Date: ${new Date(bill.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`, pageW - gutter - 220, 93, { align: 'right', width: 220 });

        // ─── 2. BOOKING ID RIBBON ─────────────────────────────────────────────
        const ribbonY = headerH;
        drawRect(0, ribbonY, pageW, 26, '#F0F4FA', null);
        doc.moveTo(0, ribbonY).lineTo(pageW, ribbonY).strokeColor(silver).lineWidth(1).stroke();
        doc.moveTo(0, ribbonY + 26).lineTo(pageW, ribbonY + 26).strokeColor(silver).lineWidth(1).stroke();

        doc.fillColor(slate)
            .font('Helvetica')
            .fontSize(8)
            .text('BOOKING REFERENCE:', gutter, ribbonY + 8);

        doc.fillColor(navy)
            .font('Helvetica-Bold')
            .fontSize(9)
            .text(bill.booking_id, gutter + 115, ribbonY + 7);

        // Dot separator
        doc.fillColor(silver)
            .circle(gutter + 285, ribbonY + 13, 2).fill();

        doc.fillColor(slate)
            .font('Helvetica')
            .fontSize(8)
            .text('PAYMENT STATUS:', gutter + 298, ribbonY + 8);

        const statusLabel = bill.payment_status || 'Pending';
        const statusColor = statusLabel === 'Fully Paid' ? '#1A6B3A' : statusLabel === 'Partially Paid' ? '#92400E' : statusLabel === 'Cancelled' ? '#DC2626' : '#7C3AED';
        const statusBg = statusLabel === 'Fully Paid' ? '#D1FAE5' : statusLabel === 'Partially Paid' ? '#FEF3C7' : statusLabel === 'Cancelled' ? '#FEE2E2' : '#EDE9FE';
        const statusW = doc.widthOfString(statusLabel, { fontSize: 8 }) + 16;

        drawRoundRect(gutter + 385, ribbonY + 5, statusW, 16, 3, statusBg, null);
        doc.fillColor(statusColor)
            .font('Helvetica-Bold')
            .fontSize(7.5)
            .text(statusLabel, gutter + 393, ribbonY + 9);

        // ─── 3. CLIENT + TOUR CARDS ───────────────────────────────────────────
        const cardsY = ribbonY + 26 + 16;
        const halfW = (contentW - 14) / 2;

        // Left card – Billed To
        drawRoundRect(gutter, cardsY, halfW, 90, 6, white, silver, 0.75);

        // Gold left border accent
        drawRect(gutter, cardsY, 3, 90, gold, null);

        doc.fillColor(slate)
            .font('Helvetica-Bold')
            .fontSize(7)
            .text('BILLED TO', gutter + 14, cardsY + 12);

        doc.fillColor(navy)
            .font('Helvetica-Bold')
            .fontSize(13)
            .text(bill.customer_name || 'Guest', gutter + 14, cardsY + 24, { width: halfW - 20 });

        const afterNameY = doc.y + 4;
        doc.fillColor(slate)
            .font('Helvetica')
            .fontSize(8)
            .text(`Phone: ${bill.customer_phone || 'N/A'}`, gutter + 14, afterNameY, { width: halfW - 20 });
        doc.text(`Email: ${bill.customer_email || 'N/A'}`, gutter + 14, doc.y + 2, { width: halfW - 20 });

        // Right card – Tour Details
        const rightCardX = gutter + halfW + 14;
        drawRoundRect(rightCardX, cardsY, halfW, 90, 6, white, silver, 0.75);
        drawRect(rightCardX, cardsY, 3, 90, gold, null);

        doc.fillColor(slate)
            .font('Helvetica-Bold')
            .fontSize(7)
            .text('YATRA & TOUR DETAILS', rightCardX + 14, cardsY + 12);

        doc.fillColor(navy)
            .font('Helvetica-Bold')
            .fontSize(12)
            .text(bill.package_name || 'Yatra Package', rightCardX + 14, cardsY + 24, { width: halfW - 20 });

        const afterPkgY = doc.y + 6;
        const startDateStr = new Date(bill.tour_start_date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

        doc.fillColor(slate)
            .font('Helvetica')
            .fontSize(8)
            .text(`Group Size:`, rightCardX + 14, afterPkgY, { continued: true, width: halfW - 20 })
            .fillColor(ink).font('Helvetica-Bold')
            .text(`  ${bill.group_size || 1} Pax`);

        doc.fillColor(slate).font('Helvetica').fontSize(8)
            .text(`Travel / Reporting Date:`, rightCardX + 14, doc.y + 2, { continued: true, width: halfW - 20 })
            .fillColor(ink).font('Helvetica-Bold')
            .text(`  ${startDateStr}`);

        if (bill.pickup_point) {
            doc.fillColor(slate).font('Helvetica').fontSize(8)
                .text(`Pickup:`, rightCardX + 14, doc.y + 2, { continued: true, width: halfW - 20 })
                .fillColor(ink).font('Helvetica-Bold')
                .text(`  ${bill.pickup_point}`);
        }

        // ─── 4. BOOKING CHARGES TABLE ─────────────────────────────────────────
        const tblY = cardsY + 90 + 20;

        // Section heading with gold rule
        doc.fillColor(navy).font('Helvetica-Bold').fontSize(10)
            .text('BOOKING CHARGES', gutter, tblY);
        doc.moveTo(gutter + 118, tblY + 7).lineTo(pageW - gutter, tblY + 7)
            .strokeColor(gold).lineWidth(1).stroke();

        // Table header
        const thY = tblY + 16;
        drawRect(gutter, thY, contentW, 22, navy, null);

        doc.fillColor(white).font('Helvetica-Bold').fontSize(8.5)
            .text('Package Description', gutter + 12, thY + 7)
            .text('Rate (INR)', pageW - gutter - 12, thY + 7, { align: 'right', width: 100 });

        // Table row
        const trY = thY + 22;
        drawRect(gutter, trY, contentW, 28, rowAlt, silver, 0.5);

        doc.fillColor(ink).font('Helvetica').fontSize(9)
            .text(`Expedition Package: ${bill.package_name} (Group of ${bill.group_size} Pax)`, gutter + 12, trY + 9, { width: contentW - 130 });
        doc.fillColor(navy).font('Helvetica-Bold').fontSize(9)
            .text(`₹ ${fmt(bill.total_package_amount)}`, pageW - gutter - 12, trY + 9, { align: 'right', width: 100 });

        hrLine(trY + 28, silver, 0.5);

        // ─── 5. PAYMENT HISTORY TABLE ─────────────────────────────────────────
        const paySecY = trY + 28 + 18;

        doc.fillColor(navy).font('Helvetica-Bold').fontSize(10)
            .text('PAYMENT HISTORY', gutter, paySecY);
        doc.moveTo(gutter + 108, paySecY + 7).lineTo(pageW - gutter, paySecY + 7)
            .strokeColor(gold).lineWidth(1).stroke();

        const phY = paySecY + 16;
        drawRect(gutter, phY, contentW, 22, navy, null);

        const phCols = [
            { label: 'Receipt ID', x: gutter + 12, w: 130 },
            { label: 'Date', x: gutter + 150, w: 75 },
            { label: 'Type', x: gutter + 228, w: 110 },
            { label: 'Method', x: gutter + 340, w: 70 },
            { label: 'Amount (INR)', x: pageW - gutter - 12, w: 100, align: 'right' }
        ];

        phCols.forEach(col => {
            doc.fillColor(white).font('Helvetica-Bold').fontSize(8)
                .text(col.label, col.x, phY + 7, { width: col.w, align: col.align || 'left' });
        });

        const payments = bill.payments_received || [];
        let curY = phY + 22;

        if (payments.length === 0) {
            drawRect(gutter, curY, contentW, 24, rowAlt, silver, 0.5);
            doc.fillColor(slate).font('Helvetica-Oblique').fontSize(8.5)
                .text('No payment transactions logged yet.', gutter + 12, curY + 7);
            curY += 24;
        } else {
            payments.forEach((pay, idx) => {
                const rowBg = idx % 2 === 0 ? white : rowAlt;
                drawRect(gutter, curY, contentW, 22, rowBg, silver, 0.3);

                const payDate = pay.date
                    ? new Date(pay.date).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' })
                    : '—';

                doc.fillColor(ink).font('Helvetica').fontSize(7.8)
                    .text(pay.receiptId || '—', gutter + 12, curY + 7, { width: 130 })
                    .text(payDate, gutter + 150, curY + 7, { width: 75 })
                    .text(pay.paymentType || 'Advance', gutter + 228, curY + 7, { width: 110 })
                    .text(pay.paymentMode || 'UPI', gutter + 340, curY + 7, { width: 70 });

                doc.fillColor(greenText).font('Helvetica-Bold').fontSize(8)
                    .text(`₹ ${fmt(pay.amountPaid)}`, pageW - gutter - 12, curY + 7, { align: 'right', width: 100 });

                curY += 22;
            });
        }
        hrLine(curY, silver, 0.5);

        // ─── 6. SUMMARY + TERMS (TWO COLUMNS) ────────────────────────────────
        const summaryY = curY + 18;
        const termColW = 230;
        const summColW = contentW - termColW - 14;
        const summColX = gutter + termColW + 14;

        // --- Terms column ---
        doc.fillColor(navy).font('Helvetica-Bold').fontSize(9)
            .text('TERMS & CONDITIONS', gutter, summaryY);
        doc.moveTo(gutter + 133, summaryY + 6).lineTo(gutter + termColW, summaryY + 6)
            .strokeColor(gold).lineWidth(0.75).stroke();

        const terms = [
            { t: 'Conduct', d: 'Safety rules violators can be removed without refund.' },
            { t: 'Damage', d: 'Any loss/damage to hotels or homestays is chargeable.' },
            { t: 'Belongings', d: 'We are not responsible for loss or theft of items.' },
            { t: 'Delays', d: 'Not liable for delays due to weather or landslides.' },
            { t: 'Amenities', d: 'Facilities availability varies by location.' },
            { t: 'Itinerary', d: 'Plans subject to change due to weather or safety.' },
            { t: 'Booking', d: 'Confirmed bookings are non-refundable/non-cancellable.' },
            { t: 'Cleanliness', d: 'Maintain cleanliness and cooperate with team members.' },
            { t: 'Spirit', d: 'Travel responsibly, respect others, enjoy the journey.' }
        ];

        const termBoxH = terms.length * 14 + 14;
        drawRoundRect(gutter, summaryY + 12, termColW, termBoxH, 5, '#F7F9FC', silver, 0.5);

        let termItemY = summaryY + 20;
        terms.forEach(term => {
            doc.fillColor(navy).font('Helvetica-Bold').fontSize(6.5)
                .text(`${term.t}:`, gutter + 8, termItemY, { continued: true, width: termColW - 16 })
                .fillColor(slate).font('Helvetica').fontSize(6.5)
                .text(` ${term.d}`, { width: termColW - 16 });
            termItemY += 14;
        });

        // --- Summary column ---
        const totalPackage = parseFloat(bill.total_package_amount || 0);
        const discount = parseFloat(bill.discount || 0);
        const netAmount = totalPackage - discount;
        const isCancelled = bill.payment_status === 'Cancelled';
        const totalPaid = payments.reduce((s, p) => s + parseFloat(p.amountPaid || 0), 0);
        const balance = isCancelled ? 0 : Math.max(0, netAmount - totalPaid);

        const summLineH = 22;
        let sY = summaryY;

        const drawSummaryRow = (label, value, labelCol, valCol, isBold = false) => {
            doc.fillColor(slate).font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5)
                .text(label, summColX, sY, { width: summColW * 0.58 });
            doc.fillColor(isBold ? navy : ink).font('Helvetica-Bold').fontSize(8.5)
                .text(value, summColX + summColW * 0.58, sY, { align: 'right', width: summColW * 0.42 });
            sY += summLineH;
        };

        drawSummaryRow('Package Price:', `₹ ${fmt(totalPackage)}`);
        hrLine(sY - 6, silver, 0.4);

        if (discount > 0) {
            doc.fillColor(slate).font('Helvetica').fontSize(8.5)
                .text('Discount:', summColX, sY, { width: summColW * 0.58 });
            doc.fillColor(redAccent).font('Helvetica-Bold').fontSize(8.5)
                .text(`– ₹ ${fmt(discount)}`, summColX + summColW * 0.58, sY, { align: 'right', width: summColW * 0.42 });
            sY += summLineH;
            hrLine(sY - 6, silver, 0.4);

            doc.fillColor(slate).font('Helvetica').fontSize(8.5)
                .text('Net Package Price:', summColX, sY, { width: summColW * 0.58 });
            doc.fillColor(ink).font('Helvetica-Bold').fontSize(8.5)
                .text(`₹ ${fmt(netAmount)}`, summColX + summColW * 0.58, sY, { align: 'right', width: summColW * 0.42 });
            sY += summLineH;
            hrLine(sY - 6, silver, 0.4);
        }

        doc.fillColor(slate).font('Helvetica').fontSize(8.5)
            .text('Total Amount Paid:', summColX, sY, { width: summColW * 0.58 });
        doc.fillColor(greenText).font('Helvetica-Bold').fontSize(8.5)
            .text(`₹ ${fmt(totalPaid)}`, summColX + summColW * 0.58, sY, { align: 'right', width: summColW * 0.42 });
        sY += summLineH + 6;

        // Balance Due box – premium design
        const balBoxH = 40;
        // Outer shadow layer
        drawRoundRect(summColX + 2, sY + 2, summColW, balBoxH, 6, isCancelled ? '#EF444422' : '#D4B86A22', null);
        // Main box
        drawRoundRect(summColX, sY, summColW, balBoxH, 6, isCancelled ? '#FEE2E2' : goldLight, isCancelled ? '#EF4444' : gold, 1.5);

        doc.fillColor(isCancelled ? '#991B1B' : '#7A5C00').font('Helvetica').fontSize(8)
            .text(isCancelled ? 'BALANCE DUE (BOOKING CANCELLED)' : 'BALANCE DUE', summColX + 12, sY + 8);
        doc.fillColor(isCancelled ? '#DC2626' : '#4A3500').font('Helvetica-Bold').fontSize(16)
            .text(isCancelled ? '₹ 0 (Cleared)' : `₹ ${fmt(balance)}`, summColX + 12, sY + 18, { width: summColW - 24, align: 'right' });

        // ─── 7. DECORATIVE MOUNTAIN DIVIDER ──────────────────────────────────
        const footDivY = 760;
        // Full-width thin gold line
        doc.moveTo(0, footDivY).lineTo(pageW, footDivY)
            .strokeColor(gold).lineWidth(0.75).stroke();

        // Mountain silhouette (simple polygon)
        doc.save()
            .fillColor(navy)
            .opacity(0.06)
            .moveTo(gutter, footDivY)
            .lineTo(gutter + 40, footDivY - 18)
            .lineTo(gutter + 70, footDivY - 8)
            .lineTo(gutter + 100, footDivY - 28)
            .lineTo(gutter + 145, footDivY - 12)
            .lineTo(gutter + 170, footDivY)
            .fill()
            .restore();

        // ─── 8. FOOTER ────────────────────────────────────────────────────────
        doc.fillColor(slate)
            .font('Helvetica-Oblique')
            .fontSize(7)
            .text('This is a computer generated invoice and requires no physical signature.', 0, footDivY + 8, { align: 'center', width: pageW });

        doc.fillColor(navy)
            .font('Helvetica-Bold')
            .fontSize(6.5)
            .text('This is a non-GST Bill of Supply issued by a non-registered supplier operating within the statutory threshold exemption limits.', 0, footDivY + 20, { align: 'center', width: pageW });

        // Page number badge
        drawRoundRect(pageW / 2 - 24, footDivY + 33, 48, 14, 3, navy, null);
        doc.fillColor(gold).font('Helvetica-Bold').fontSize(7)
            .text('Page 1 of 1', pageW / 2 - 22, footDivY + 37);

        doc.end();
    } catch (err) {
        console.error('API Generate PDF Error:', err);
        res.status(500).send('Failed to generate bill PDF: ' + err.message);
    }
});

// ==========================================
// ONLINE PAYMENT GATEWAY ROUTES (RAZORPAY)
// ==========================================

// 1. Lookup Booking Bill Details for Payment (Rate-limited + Last-4 Phone verification + Masked PII)
app.get('/api/payment/lookup/:bookingId', paymentLookupLimiter, async (req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }
        const bookingId = String(req.params.bookingId || '').toUpperCase().trim().slice(0, 64);
        const phoneCheck = getLast4Digits(req.query.phone);
        if (!bookingId || !phoneCheck) {
            return res.status(400).json({ error: 'Booking ID and last 4 digits of registered phone number are required.' });
        }

        const { data: bill, error } = await supabase
            .from('booking_bills')
            .select('*')
            .eq('booking_id', bookingId)
            .maybeSingle();

        if (error) throw error;
        const billLast4 = bill ? getLast4Digits(bill.customer_phone) : '';
        if (!bill || !billLast4 || billLast4 !== phoneCheck) {
            return res.status(404).json({ error: 'Booking record not found or phone digits did not match.' });
        }

        const discount = Math.max(0, parseFloat(bill.discount || 0));
        const gross = Math.max(0, parseFloat(bill.total_package_amount || 0));
        const netAmount = Math.max(0, gross - discount);
        const payments = Array.isArray(bill.payments_received) ? bill.payments_received : [];
        const totalPaid = payments.length > 0
            ? payments.reduce((sum, p) => sum + (parseFloat(p.amountPaid) || 0), 0)
            : Math.max(0, netAmount - parseFloat(bill.balance_remaining || 0));
        const balanceRemaining = bill.payment_status === 'Cancelled' ? 0 : Math.max(0, netAmount - totalPaid);

        res.json({
            booking_id: bill.booking_id,
            customer_name: bill.customer_name,
            customer_phone: maskPhone(bill.customer_phone),
            group_size: bill.group_size,
            tour_start_date: bill.tour_start_date,
            package_name: bill.package_name,
            total_package_amount: gross,
            discount: discount,
            net_package_amount: netAmount,
            balance_remaining: balanceRemaining,
            payment_status: bill.payment_status,
            total_paid: totalPaid
        });
    } catch (err) {
        console.error('API Payment Lookup Error:', err);
        res.status(500).json({ error: 'Failed to look up booking details.' });
    }
});

// 2. Create Razorpay Order (Server-authoritative pricing & existing bill bounds)
app.post('/api/create-order', paymentOrderLimiter, async (req, res) => {
    try {
        const body = req.body || {};
        const bookingId = String(body.bookingId || '').trim();
        const currency = 'INR';

        if (!bookingId) {
            return res.status(400).json({ error: 'Booking ID is required to create a payment order.' });
        }

        if (!razorpayKeyId || !razorpayKeySecret || !razorpay) {
            return res.status(500).json({ error: 'Razorpay payment gateway is not configured.' });
        }

        if (!supabase) {
            return res.status(500).json({ error: 'Database service unavailable' });
        }

        let actualBookingId = bookingId;
        let expectedAmountInr = 0;

        if (bookingId === 'PENDING') {
            const packageName = String(body.packageName || '').trim().slice(0, 160);
            const unitPrice = resolveCatalogPackageUnitPrice(packageName);
            if (!unitPrice) {
                return res.status(400).json({ error: 'Selected package requires a custom quote before online payment.' });
            }

            const customerName = String(body.customerName || '').trim().slice(0, 120);
            const customerPhone = String(body.customerPhone || '').trim().slice(0, 32);
            const customerEmail = String(body.customerEmail || '').trim().toLowerCase().slice(0, 160);
            if (!customerName || customerPhone.replace(/\D/g, '').length < 10) {
                return res.status(400).json({ error: 'Valid traveler name and 10-digit mobile number are required.' });
            }

            const groupSize = Math.min(50, Math.max(1, parseInt(body.groupSize, 10) || 1));
            const grossTotal = unitPrice * groupSize;
            const discountPct = resolvePromoDiscountPercent(body.promoCode);
            const discountVal = Math.round(grossTotal * (discountPct / 100));
            const netTotal = Math.max(0, grossTotal - discountVal);
            const paymentMode = String(body.paymentMode || 'full').toLowerCase() === 'token' ? 'token' : 'full';
            expectedAmountInr = paymentMode === 'token' ? Math.round(netTotal * 0.1) : netTotal;

            if (expectedAmountInr < 100) {
                return res.status(400).json({ error: 'Minimum online payment amount is ₹100.' });
            }

            actualBookingId = 'RY-ONL-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 10);
            const newBill = {
                booking_id: actualBookingId,
                customer_name: customerName,
                customer_phone: customerPhone,
                customer_email: customerEmail,
                group_size: groupSize,
                tour_start_date: String(body.tourStartDate || new Date().toISOString().split('T')[0]).slice(0, 32),
                package_name: packageName,
                total_package_amount: grossTotal,
                discount: discountVal,
                payments_received: [],
                balance_remaining: netTotal,
                payment_status: 'Pending'
            };

            const { error: dbError } = await supabase
                .from('booking_bills')
                .insert([newBill]);

            if (dbError) {
                console.error('Error creating pending booking bill in Supabase:', dbError);
                return res.status(500).json({ error: 'Failed to create booking invoice record.' });
            }
        } else {
            const cleanBookingId = bookingId.toUpperCase().slice(0, 64);
            const phoneLast4 = getLast4Digits(body.verificationPhone || body.customerPhone);
            const { data: bill, error: billErr } = await supabase
                .from('booking_bills')
                .select('*')
                .eq('booking_id', cleanBookingId)
                .maybeSingle();

            if (billErr) throw billErr;
            if (!bill) {
                return res.status(404).json({ error: 'Booking record not found.' });
            }
            const billLast4 = getLast4Digits(bill.customer_phone);
            if (!billLast4 || billLast4 !== phoneLast4) {
                return res.status(403).json({ error: 'Phone verification mismatch for this booking.' });
            }
            if (bill.payment_status === 'Cancelled') {
                return res.status(400).json({ error: 'This booking has been cancelled and cannot accept payments.' });
            }

            const gross = Math.max(0, parseFloat(bill.total_package_amount || 0));
            const disc = Math.max(0, parseFloat(bill.discount || 0));
            const netAmount = Math.max(0, gross - disc);
            const payments = Array.isArray(bill.payments_received) ? bill.payments_received : [];
            const alreadyPaid = payments.reduce((sum, p) => sum + (parseFloat(p.amountPaid) || 0), 0);
            const remaining = Math.max(0, netAmount - alreadyPaid);

            if (remaining <= 0 || bill.payment_status === 'Fully Paid') {
                return res.status(400).json({ error: 'This booking is already fully paid.' });
            }

            const requestedAmount = parseFloat(body.amount);
            if (isNaN(requestedAmount) || requestedAmount <= 0) {
                return res.status(400).json({ error: 'Invalid payment amount.' });
            }
            if (requestedAmount > remaining + 0.01) {
                return res.status(400).json({ error: 'Payment amount exceeds remaining balance.' });
            }
            if (requestedAmount < 100 && remaining >= 100) {
                return res.status(400).json({ error: 'Minimum online payment amount is ₹100.' });
            }

            actualBookingId = bill.booking_id;
            expectedAmountInr = requestedAmount;
        }

        const amountInPaise = Math.round(expectedAmountInr * 100);
        if (amountInPaise < 100) {
            return res.status(400).json({ error: 'Amount must be at least ₹1 (100 paise).' });
        }

        const orderReceipt = ('rcpt_' + actualBookingId.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 16) + '_' + Date.now().toString().slice(-6)).slice(0, 40);
        const options = {
            amount: amountInPaise,
            currency,
            receipt: orderReceipt,
            notes: {
                bookingId: actualBookingId,
                expectedAmountInr: String(expectedAmountInr)
            }
        };

        let order;
        try {
            order = await razorpay.orders.create(options);
        } catch (err) {
            console.error('Razorpay SDK Order Error:', err);
            if (err.statusCode === 401 || (err.error && err.error.code === 'BAD_REQUEST_ERROR' && String(err.message).toLowerCase().includes('auth'))) {
                return res.status(401).json({ error: 'Razorpay authentication failed' });
            }
            return res.status(500).json({ error: 'Payment gateway failed to create order.' });
        }

        res.json({
            order_id: order.id,
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            key_id: razorpayKeyId,
            keyId: razorpayKeyId,
            receipt: order.receipt,
            bookingId: actualBookingId
        });
    } catch (err) {
        console.error('API Create Order Error:', err);
        res.status(500).json({ error: 'Failed to initialize payment order.' });
    }
});

// 3. Verify Razorpay Payment Signature + Fetch Authoritative Razorpay Payment + Replay Guard
app.post('/api/verify-payment', paymentOrderLimiter, async (req, res) => {
    try {
        const orderId = String(req.body?.razorpay_order_id || req.body?.order_id || '').trim();
        const paymentId = String(req.body?.razorpay_payment_id || req.body?.payment_id || '').trim();
        const signature = String(req.body?.razorpay_signature || req.body?.signature || '').trim();
        const clientBookingId = String(req.body?.bookingId || '').trim();

        if (!orderId || !paymentId || !signature) {
            return res.status(400).json({
                success: false,
                error: 'Missing required fields: razorpay_order_id, razorpay_payment_id, and razorpay_signature are required'
            });
        }

        if (!razorpayKeySecret || !razorpay) {
            return res.status(500).json({
                success: false,
                error: 'Razorpay key secret not configured on server'
            });
        }

        // Cryptographic Signature Verification: HMAC-SHA256(order_id + "|" + payment_id, KEY_SECRET)
        const body = orderId + '|' + paymentId;
        const expectedSignature = crypto
            .createHmac('sha256', razorpayKeySecret)
            .update(body)
            .digest('hex');

        let isMatch = false;
        try {
            isMatch = (expectedSignature.length === signature.length) &&
                crypto.timingSafeEqual(Buffer.from(expectedSignature, 'utf8'), Buffer.from(signature, 'utf8'));
        } catch (e) {
            isMatch = false;
        }

        if (!isMatch) {
            return res.status(400).json({
                success: false,
                error: 'Signature verification failed. Invalid payment signature.'
            });
        }

        // Fetch authoritative order & payment record from Razorpay (prevents client amountPaid spoofing)
        const [rzpOrder, rzpPayment] = await Promise.all([
            razorpay.orders.fetch(orderId),
            razorpay.payments.fetch(paymentId)
        ]);

        if (!rzpPayment || rzpPayment.order_id !== orderId || rzpPayment.currency !== 'INR') {
            return res.status(400).json({
                success: false,
                error: 'Payment record does not match the specified order.'
            });
        }

        if (rzpPayment.status !== 'captured' && rzpPayment.status !== 'authorized') {
            return res.status(400).json({
                success: false,
                error: `Payment is not completed (status: ${rzpPayment.status}).`
            });
        }

        const verifiedPaidInr = (Number(rzpPayment.amount) || 0) / 100;
        if (verifiedPaidInr <= 0) {
            return res.status(400).json({ success: false, error: 'Verified payment amount must be positive.' });
        }

        const orderBookingId = rzpOrder?.notes?.bookingId ? String(rzpOrder.notes.bookingId).trim() : '';
        if (orderBookingId && clientBookingId && orderBookingId.toUpperCase() !== clientBookingId.toUpperCase()) {
            return res.status(400).json({
                success: false,
                error: 'Booking reference mismatch for verified payment order.'
            });
        }
        const targetBookingId = orderBookingId || clientBookingId;

        const receiptId = paymentId;
        let updatedBill = null;
        let pdfUrl = null;

        if (targetBookingId && supabase) {
            const { data: bill, error: fetchErr } = await supabase
                .from('booking_bills')
                .select('*')
                .eq('booking_id', targetBookingId)
                .maybeSingle();

            if (fetchErr) throw fetchErr;
            if (bill) {
                const existingPayments = Array.isArray(bill.payments_received) ? bill.payments_received : [];
                // Replay protection: never credit the same Razorpay paymentId twice
                const alreadyLogged = existingPayments.some(p => p && String(p.receiptId) === String(receiptId));
                if (alreadyLogged) {
                    const existingToken = signPdfToken(bill.id, bill.booking_id);
                    return res.json({
                        success: true,
                        alreadyVerified: true,
                        message: 'Payment already verified and recorded',
                        receiptId,
                        order_id: orderId,
                        payment_id: paymentId,
                        verifiedAmount: verifiedPaidInr,
                        bill,
                        pdfUrl: `/api/billing/${bill.id}/pdf?token=${encodeURIComponent(existingToken)}`
                    });
                }

                const newPayment = {
                    receiptId,
                    amountPaid: verifiedPaidInr,
                    date: new Date().toISOString().split('T')[0],
                    paymentMode: 'Online (Razorpay)',
                    paymentType: existingPayments.length === 0 ? 'Online Advance' : 'Online Installment'
                };

                const updatedPayments = [...existingPayments, newPayment];
                const totalPaid = updatedPayments.reduce((sum, p) => sum + (parseFloat(p.amountPaid) || 0), 0);
                const discount = Math.max(0, parseFloat(bill.discount || 0));
                const netAmount = Math.max(0, parseFloat(bill.total_package_amount || 0) - discount);
                const newBalance = Math.max(0, netAmount - totalPaid);

                let newStatus = 'Pending';
                if (totalPaid > 0) {
                    newStatus = totalPaid >= netAmount ? 'Fully Paid' : 'Partially Paid';
                }

                const { data: billResult, error: updErr } = await supabase
                    .from('booking_bills')
                    .update({
                        payments_received: updatedPayments,
                        balance_remaining: newBalance,
                        payment_status: newStatus
                    })
                    .eq('id', bill.id)
                    .select()
                    .single();

                if (updErr) throw updErr;
                updatedBill = billResult;
                if (updatedBill && updatedBill.id) {
                    const pdfToken = signPdfToken(updatedBill.id, updatedBill.booking_id);
                    pdfUrl = `/api/billing/${updatedBill.id}/pdf?token=${encodeURIComponent(pdfToken)}`;
                }
            }
        }

        res.json({
            success: true,
            message: 'Payment verified successfully',
            receiptId,
            order_id: orderId,
            payment_id: paymentId,
            verifiedAmount: verifiedPaidInr,
            bill: updatedBill,
            pdfUrl
        });
    } catch (err) {
        console.error('API Payment Verification Error:', err);
        res.status(500).json({ success: false, error: 'Internal payment verification error' });
    }
});

// Serve payment.html with clean URL support + no-store cache headers
app.get(['/payment', '/payment.html'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    res.sendFile(path.join(__dirname, 'payment.html'));
});

// Serve admin.html — cache-busting + noindex to prevent search engine indexing
app.get(['/admin', '/admin.html'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    res.sendFile(path.join(__dirname, 'admin.html'));
});

// Serve lead-details.html — cache-busting + noindex to prevent search engine indexing
app.get(['/lead-details', '/lead-details.html'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    res.sendFile(path.join(__dirname, 'lead-details.html'));
});


// Simple in-memory cache for Google Reviews
let googleReviewsCache = {
    data: null,
    timestamp: 0
};
const CACHE_DURATION = 6 * 60 * 60 * 1000; // 6 hours — auto-refreshes live rating/count

app.get('/api/google-reviews', reviewsLimiter, async (req, res) => {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
    const placeId = process.env.GOOGLE_PLACE_ID || 'ChIJUaOjOEsloTkRjOLS3RK_S_A';
    const now = Date.now();

    // Only allow authenticated administrators to bypass cache
    let forceRefresh = false;
    if (req.query.refresh === 'true' || req.query.refresh === '1') {
        const authHeader = req.headers['authorization'];
        const token = authHeader && authHeader.split(' ')[1];
        if (token && !tokenBlacklist.has(token)) {
            try {
                const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
                if (decoded && decoded.role === 'admin') forceRefresh = true;
            } catch (e) { }
        }
    }

    if (!forceRefresh && googleReviewsCache.data && (now - googleReviewsCache.timestamp < CACHE_DURATION)) {
        return res.json(googleReviewsCache.data);
    }

    const fallbackReviews = {
        rating: 5.0,
        user_ratings_total: 39,
        reviews: [
            {
                author_name: "Himanshi Kharkwal",
                profile_photo_url: "https://lh3.googleusercontent.com/a/ACg8ocJyJXlXrDQytDWWEc8w4iuI1LjBURhF0CZ0R8AwIhGMhSpGLA=s128-c0x00000000-cc-rp-mo",
                rating: 5,
                text: "One of the best adventure experiences I've ever had with Rudra-Ansh Yatra! Thank you Rudra-Ansh Yatra for making our Munsyari, Khaliya Top Trip so smooth and memorable. The entire team was professional, friendly, and made us feel safe throughout the journey. Highly recommended to anyone looking for an unforgettable adventure. Thank you, Rudra-Ansh Yatra, for such an amazing experience! ❤️🏔️",
                relative_time_description: "a month ago",
                photos: [
                    "assets/images/khaliya-top.webp"
                ]
            },
            {
                author_name: "Ranjan Bhatt",
                profile_photo_url: "https://lh3.googleusercontent.com/a/ACg8ocIp7GFDi4YaR5mXRTAA8baFKFYxp_CZNdsq-C4t4IyaMAr3fA=s128-c0x00000000-cc-rp-mo",
                rating: 5,
                text: "I recently completed the Adi Kailash & Om Parvat Yatra with Rudraansh Yatra, and it was truly a memorable experience. The entire trip was very well organized from start to finish. The team was professional, friendly, and always ready to help.",
                relative_time_description: "a month ago",
                photos: [
                    "assets/images/om-parvat-group.webp?v=2",
                    "assets/images/adi-kailash-senior-citizens.webp"
                ]
            },
            {
                author_name: "Thakur Dheerendra",
                profile_photo_url: "https://lh3.googleusercontent.com/a-/ALV-UjVIlfMyXRcpuoDTiSzmDRN20d1gVWmwCkFKl8REcez0qaPvM9R5=s128-c0x00000000-cc-rp-mo-ba2",
                rating: 5,
                text: "Huge thanks to Rudraansh Yatra for their brilliant support during the Adi Kailash Parikrama Run 2025! 🏔️ Running at 15,000 ft requires a lot of backend support, and these local Pithoragarh experts nailed it. From quick Inner Line Permits to the best local homestays and 4x4 rides in the Vyas Valley, their service is unmatched. Highly recommend them for any Adi Kailash or Om Parvat Yatra! 🏃‍♂️⛰️",
                relative_time_description: "2 months ago",
                photos: [
                    "assets/images/Kailash.webp"
                ]
            },
            {
                author_name: "Deepak Mehta",
                profile_photo_url: "https://lh3.googleusercontent.com/a/ACg8ocJyAMsPXyMgLZSQk3ahxcctZVAJrZQk5ADf-FEEuiCzCeCJTA=s128-c0x00000000-cc-rp-mo",
                rating: 5,
                text: "What an amazing trip! Beautiful views, great memories, and unforgettable moments. Can't wait to come back",
                relative_time_description: "2 months ago",
                photos: [
                    "assets/images/Kailash.webp",
                    "assets/images/adi-kailash-panchachuli.webp"
                ]
            },
            {
                author_name: "Sachin Tiwari",
                profile_photo_url: "https://lh3.googleusercontent.com/a/ACg8ocJipFGjUGtN4mSZ2XhFJaKYByZeZuuHBUgdFt4-tFBFdIAwqg=s128-c0x00000000-cc-rp-mo",
                rating: 5,
                text: "The rudraansh yatra gave me the best travel experience. Everything was well organized, and the hotel and food arrangements were excellent. I truly appreciated the comfort, care, and quality they provided throughout the trip.",
                relative_time_description: "2 months ago",
                photos: [
                    "assets/images/Panchacholi.webp",
                    "assets/images/khaliya-top.webp"
                ]
            }
        ]
    };

    if (!apiKey) {
        googleReviewsCache = { data: fallbackReviews, timestamp: now };
        return res.json(fallbackReviews);
    }

    try {
        const url = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(placeId)}&fields=reviews,rating,user_ratings_total&key=${apiKey}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout
        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(timeoutId);
        const json = await response.json();

        if (json.status === 'OK' && json.result) {
            const resultData = {
                rating: json.result.rating || 5.0,
                user_ratings_total: json.result.user_ratings_total || 39,
                reviews: (json.result.reviews || []).map(r => ({
                    author_name: r.author_name,
                    profile_photo_url: r.profile_photo_url || "",
                    rating: r.rating || 5,
                    text: r.text,
                    relative_time_description: r.relative_time_description || "Verified Customer",
                    photos: (r.photos && r.photos.length > 0)
                        ? r.photos.map(p => `/api/google-reviews/photo?ref=${encodeURIComponent(p.photo_reference)}`)
                        : []
                }))
            };
            googleReviewsCache = { data: resultData, timestamp: now };
            return res.json(resultData);
        } else {
            console.error("Google Places API error:", json.error_message || json.status);
            return res.json(fallbackReviews);
        }
    } catch (err) {
        console.error("Failed to fetch Google Reviews:", err);
        return res.json(fallbackReviews);
    }
});

// Safe photo proxy so GOOGLE_MAPS_API_KEY is never exposed in client JSON/HTML
app.get('/api/google-reviews/photo', reviewsLimiter, async (req, res) => {
    try {
        const apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
        const ref = String(req.query.ref || '').trim();
        if (!apiKey || !/^[A-Za-z0-9_-]{10,600}$/.test(ref)) {
            return res.status(404).end();
        }
        const photoUrl = `https://maps.googleapis.com/maps/api/place/photo?maxwidth=400&photo_reference=${encodeURIComponent(ref)}&key=${apiKey}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const upstream = await fetch(photoUrl, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!upstream.ok) return res.status(404).end();
        const ct = upstream.headers.get('content-type') || 'image/jpeg';
        if (!ct.startsWith('image/')) return res.status(404).end();
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.setHeader('Content-Type', ct);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
    } catch (e) {
        res.status(404).end();
    }
});

// Force-refresh Google Reviews cache (Admin only)
app.all('/api/google-reviews/refresh', authenticateToken, requireAdmin, (req, res) => {
    googleReviewsCache = { data: null, timestamp: 0 };
    console.log('[Google Reviews] Cache cleared by admin — next request will fetch live data from Google Places API');
    res.json({ success: true, message: 'Cache cleared. Homepage will now fetch fresh live Google rating and reviews.' });
});


// Meta Leads Webhook Verification (GET)
app.get('/api/webhooks/meta-leads', (req, res) => {
    const hubMode = req.query['hub.mode'];
    const hubVerifyToken = String(req.query['hub.verify_token'] || '');
    const hubChallenge = req.query['hub.challenge'];

    const localVerifyToken = process.env.META_VERIFY_TOKEN;
    if (!localVerifyToken) {
        return res.status(503).send('Webhook verification token not configured');
    }

    const tokenMatch = hubVerifyToken.length === localVerifyToken.length &&
        crypto.timingSafeEqual(Buffer.from(hubVerifyToken, 'utf8'), Buffer.from(localVerifyToken, 'utf8'));

    if (hubMode === 'subscribe' && tokenMatch) {
        console.log('Meta Leads Webhook Verified successfully.');
        res.status(200).send(hubChallenge);
    } else {
        console.warn('Meta Leads Webhook Verification failed. Token mismatch.');
        res.sendStatus(403);
    }
});

// Meta Leads Webhook Event Handler (POST — requires X-Hub-Signature-256 HMAC verification)
app.post('/api/webhooks/meta-leads', async (req, res) => {
    try {
        const appSecret = process.env.META_APP_SECRET || process.env.META_VERIFY_TOKEN;
        if (!appSecret) {
            return res.status(503).json({ error: 'Meta webhook secret not configured' });
        }

        const sigHeader = String(req.headers['x-hub-signature-256'] || '');
        const rawPayload = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
        const expectedSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawPayload).digest('hex');

        const isValidSig = sigHeader.length === expectedSig.length &&
            crypto.timingSafeEqual(Buffer.from(sigHeader, 'utf8'), Buffer.from(expectedSig, 'utf8'));
        if (!isValidSig) {
            console.warn('[Meta Webhook] Invalid or missing X-Hub-Signature-256');
            return res.sendStatus(403);
        }

        const body = req.body;
        console.log('Meta Leads Webhook payload received.');

        if (!body || body.object !== 'page') {
            return res.sendStatus(404);
        }

        // Send 200 OK immediately as required by Meta to prevent timeout retries
        res.status(200).send('EVENT_RECEIVED');

        const entries = body.entry || [];
        for (const entry of entries) {
            const changes = entry.changes || [];
            for (const change of changes) {
                if (change.field === 'leadgen') {
                    const leadgenId = change.value.leadgen_id;
                    const formId = change.value.form_id;
                    const adId = change.value.ad_id;

                    if (leadgenId) {
                        // Process leadgen event in the background (async)
                        processMetaLead(leadgenId, formId, adId).catch(err => {
                            console.error('Error processing Meta Lead in background:', err);
                        });
                    }
                }
            }
        }
    } catch (err) {
        console.error('Error handling Meta Leads webhook:', err);
    }
});

// Helper to fetch details from Meta Graph API and insert into Supabase CRM
async function processMetaLead(leadgenId, formId, adId) {
    try {
        const pageAccessToken = process.env.META_PAGE_ACCESS_TOKEN;

        let name = 'Meta Lead';
        let phone = '';
        let email = '';
        let source = 'Meta Leads';
        let remarks = `Form ID: ${formId || 'N/A'}, Ad ID: ${adId || 'N/A'}, Leadgen ID: ${leadgenId}`;

        if (pageAccessToken) {
            const graphUrl = `https://graph.facebook.com/v19.0/${leadgenId}?fields=field_data,created_time&access_token=${pageAccessToken}`;

            console.log(`Querying Meta Graph API for lead ID ${leadgenId}...`);
            const response = await fetch(graphUrl);
            const data = await response.json();

            if (response.ok && data.field_data) {
                data.field_data.forEach(field => {
                    const fieldName = (field.name || '').toLowerCase();
                    const fieldVal = field.values ? field.values[0] : '';

                    if (fieldName.includes('full_name') || fieldName.includes('first_name') || fieldName === 'name') {
                        name = fieldVal;
                    } else if (fieldName.includes('phone') || fieldName.includes('contact')) {
                        phone = fieldVal;
                    } else if (fieldName.includes('email')) {
                        email = fieldVal;
                    } else {
                        remarks += `\n${field.name}: ${fieldVal}`;
                    }
                });
                source = `Meta Leads: ${formId || 'Ad Form'}`;
            } else {
                console.error('Failed to fetch lead info from Graph API:', data.error || 'Unknown Graph API Error');
                remarks += `\n(Could not retrieve lead details: Access token or permissions issue)`;
            }
        } else {
            console.log('META_PAGE_ACCESS_TOKEN is missing. Inserting placeholder lead.');
            name = `Meta Lead #${leadgenId.slice(-4)}`;
            remarks += `\n(Details pending: Add META_PAGE_ACCESS_TOKEN to environment variables)`;
        }

        // Insert lead into Supabase leads table
        if (supabase) {
            const { error } = await supabase.from('leads').insert([{
                name,
                phone: phone || 'Pending',
                email: email || 'Pending',
                source,
                status: 'New',
                remarks,
                created_at: new Date()
            }]);

            if (error) {
                console.error('Error inserting Meta Lead into Supabase:', error.message);
            } else {
                console.log(`Successfully integrated Meta Lead: ${name}`);
            }
        } else {
            console.error('Supabase client is not initialized. Cannot save lead.');
        }
    } catch (err) {
        console.error('Error processing Meta lead:', err);
    }
}

// ── Google Sheets Meta Leads Automated Sync ─────────────────────────────────────
const GOOGLE_SHEET_LEADS_URL = process.env.GOOGLE_SHEET_LEADS_URL || 'https://docs.google.com/spreadsheets/d/199vP8Q-QYvbzVUTV-L_RexABWoOSWB6QzFMD8ez0iD0/export?format=csv';

async function syncGoogleSheetLeads() {
    try {
        if (!supabase) {
            console.error('[Google Sheet Sync] Supabase client not initialized.');
            return { success: false, message: 'Supabase client not initialized' };
        }

        console.log('[Google Sheet Sync] Fetching Google Sheet CSV...');
        const sheetController = new AbortController();
        const sheetTimeout = setTimeout(() => sheetController.abort(), 10000); // 10s timeout
        const response = await fetch(GOOGLE_SHEET_LEADS_URL, { signal: sheetController.signal });
        clearTimeout(sheetTimeout);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        const text = await response.text();

        const parseCSV = (csvText) => {
            const lines = csvText.split(/\r?\n/);
            if (lines.length < 2) return [];

            const parseLine = (line) => {
                const cols = [];
                let inside = false;
                let cur = '';
                for (let i = 0; i < line.length; i++) {
                    const c = line[i];
                    if (c === '"') inside = !inside;
                    else if (c === ',' && !inside) {
                        cols.push(cur.trim().replace(/^"|"$/g, ''));
                        cur = '';
                    } else cur += c;
                }
                cols.push(cur.trim().replace(/^"|"$/g, ''));
                return cols;
            };

            const headers = parseLine(lines[0]).map(h => h.toLowerCase());
            const rows = [];
            for (let i = 1; i < lines.length; i++) {
                if (!lines[i].trim()) continue;
                const cols = parseLine(lines[i]);
                const obj = {};
                headers.forEach((h, idx) => { obj[h] = cols[idx] || ''; });
                rows.push(obj);
            }
            return rows;
        };

        const rows = parseCSV(text);
        if (rows.length === 0) {
            return { success: true, newLeadsCount: 0, totalSheetRows: 0, duplicateCount: 0 };
        }

        const normalizePhone = (p) => (p || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10);

        // ── PAGINATED fetch of ALL existing leads for comprehensive deduplication ──
        const existingPhones = new Set();
        const existingEmails = new Set();
        const existingNameKeys = new Set();

        let page = 0;
        const PAGE_SIZE = 1000;
        while (true) {
            const { data: leadPage, error: fetchErr } = await supabase
                .from('leads')
                .select('name, phone, email')
                .order('id', { ascending: true })
                .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
            if (fetchErr) throw fetchErr;
            if (!leadPage || leadPage.length === 0) break;
            leadPage.forEach(l => {
                const norm = normalizePhone(l.phone);
                if (norm.length >= 7) existingPhones.add(norm);

                const em = (l.email || '').trim().toLowerCase();
                if (em && !em.includes('test@') && !em.includes('dummy')) existingEmails.add(em);

                const nm = (l.name || '').trim().toLowerCase();
                if (nm) {
                    if (em) existingNameKeys.add(`${nm}:::${em}`);
                    if (norm.length >= 7) existingNameKeys.add(`${nm}:::${norm}`);
                    existingNameKeys.add(`name:::${nm}`);
                }
            });
            if (leadPage.length < PAGE_SIZE) break; // last page
            page++;
            await new Promise(r => setTimeout(r, 20)); // Yield to event loop between pages
        }
        console.log(`[Google Sheet Sync] Loaded ${existingPhones.size} phones, ${existingEmails.size} emails, and ${existingNameKeys.size} keys from existing leads.`);

        const toInsert = [];
        const seenPhonesInSheet = new Set();
        const seenEmailsInSheet = new Set();
        const seenNameKeysInSheet = new Set();
        let duplicateCount = 0;

        for (const r of rows) {
            const name = (r.full_name || r.name || '').trim();
            if (!name) continue;

            // Skip Meta test / placeholder rows
            const emailVal = (r.email || '').toLowerCase().trim();
            if (
                name.toLowerCase().includes('test lead') ||
                name.toLowerCase().includes('dummy data') ||
                name.startsWith('<test') ||
                emailVal === 'test@meta.com' ||
                emailVal.includes('dummy')
            ) continue;

            const rawPhone = (r.phone_number || r.phone || '').replace(/^p:/i, '').trim();
            const norm = normalizePhone(rawPhone);
            const nm = name.toLowerCase();
            const nameEmailKey = emailVal ? `${nm}:::${emailVal}` : '';
            const namePhoneKey = norm.length >= 7 ? `${nm}:::${norm}` : '';
            const nameOnlyKey = `name:::${nm}`;

            let isDuplicate = false;

            // 1. Check by valid phone number (>= 7 digits)
            if (norm.length >= 7) {
                if (existingPhones.has(norm) || seenPhonesInSheet.has(norm)) {
                    isDuplicate = true;
                }
            }

            // 2. Check by valid email (if not already matched)
            if (!isDuplicate && emailVal && !emailVal.includes('test@') && !emailVal.includes('dummy')) {
                if (existingEmails.has(emailVal) || seenEmailsInSheet.has(emailVal)) {
                    isDuplicate = true;
                }
            }

            // 3. Check by Name + Email or Name + Phone or Name alone (for short/invalid phones)
            if (!isDuplicate) {
                if (nameEmailKey && (existingNameKeys.has(nameEmailKey) || seenNameKeysInSheet.has(nameEmailKey))) {
                    isDuplicate = true;
                } else if (namePhoneKey && (existingNameKeys.has(namePhoneKey) || seenNameKeysInSheet.has(namePhoneKey))) {
                    isDuplicate = true;
                } else if (norm.length < 7 && !emailVal && (existingNameKeys.has(nameOnlyKey) || seenNameKeysInSheet.has(nameOnlyKey))) {
                    isDuplicate = true;
                }
            }

            if (isDuplicate) {
                duplicateCount++;
                continue;
            }

            // Mark this sheet lead as seen
            if (norm.length >= 7) seenPhonesInSheet.add(norm);
            if (emailVal) seenEmailsInSheet.add(emailVal);
            if (nameEmailKey) seenNameKeysInSheet.add(nameEmailKey);
            if (namePhoneKey) seenNameKeysInSheet.add(namePhoneKey);
            if (nameOnlyKey) seenNameKeysInSheet.add(nameOnlyKey);

            const whenYatra = r['when_are_you_planning_your_yatra?'] || r.when_are_you_planning_your_yatra || '';
            const peopleInfo = r['how_many_people_are_planning_to_travel?'] || r.how_many_people_are_planning_to_travel || '';

            let travelersNum = 1;
            const parsedInt = parseInt(peopleInfo, 10);
            // Clamp to valid int32 range and realistic group size (1–99)
            // Guards against phone numbers accidentally in the travelers column
            if (!isNaN(parsedInt) && parsedInt > 0 && parsedInt <= 99) {
                travelersNum = parsedInt;
            }

            const remarksArr = [];
            if (whenYatra) remarksArr.push(`Planning: ${whenYatra}`);
            if (peopleInfo) remarksArr.push(`Travelers Info: ${peopleInfo}`);
            if (r.campaign_name) remarksArr.push(`Campaign: ${r.campaign_name}`);
            const remarks = remarksArr.join(' | ');

            toInsert.push({
                name: name,
                phone: String(rawPhone || 'N/A').trim(),
                email: (r.email || '').trim(),
                destination: (r.form_name || r.destination || '').trim(),
                source: 'Meta Sheet Sync',
                status: 'New',
                travelers: travelersNum,
                remarks: remarks,
                created_at: r.created_time ? new Date(r.created_time).toISOString() : new Date().toISOString()
            });
        }

        let insertedCount = 0;
        let skippedCount = 0;
        if (toInsert.length > 0) {
            // Batch insert in chunks of 25 for dramatic speedup and zero event-loop blocking
            const BATCH_SIZE = 25;
            for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
                const batch = toInsert.slice(i, i + BATCH_SIZE).map(lead => ({
                    name: String(lead.name || '').trim(),
                    phone: String(lead.phone || 'N/A').trim(),
                    email: String(lead.email || '').trim(),
                    destination: String(lead.destination || '').trim(),
                    source: String(lead.source || 'Meta Sheet Sync'),
                    status: String(lead.status || 'New'),
                    travelers: (Number.isInteger(lead.travelers) && lead.travelers > 0 && lead.travelers <= 99) ? lead.travelers : 1,
                    remarks: String(lead.remarks || '').trim(),
                    created_at: lead.created_at
                }));

                const { error: batchErr } = await supabase.from('leads').insert(batch);
                if (batchErr) {
                    console.warn(`[Google Sheet Sync] Batch insert error, falling back to individual inserts: ${batchErr.message}`);
                    for (const row of batch) {
                        const { error: rowErr } = await supabase.from('leads').insert([row]);
                        if (rowErr) {
                            console.error(`[Google Sheet Sync] Skipped row (${row.name} / ${row.phone}): ${rowErr.message}`);
                            skippedCount++;
                        } else {
                            insertedCount++;
                        }
                    }
                } else {
                    insertedCount += batch.length;
                }
                // Yield to event loop to allow pending HTTP requests to process smoothly
                await new Promise(r => setTimeout(r, 40));
            }
            console.log(`[Google Sheet Sync] Imported ${insertedCount} leads. Skipped ${skippedCount} bad rows. Duplicates: ${duplicateCount}.`);
        } else {
            console.log(`[Google Sheet Sync] Check complete. No new leads to import (${duplicateCount} duplicates skipped).`);
        }

        return {
            success: true,
            newLeadsCount: insertedCount,
            skippedCount: skippedCount,
            totalSheetRows: rows.length,
            duplicateCount: duplicateCount
        };
    } catch (err) {
        console.error('[Google Sheet Sync] Error syncing Google Sheet leads:', err);
        return { success: false, error: err.message };
    }
}

// Admin API Route to manually trigger Google Sheet Sync (Admin Only)
app.post('/api/admin/sync-google-sheet-leads', authenticateToken, requireAdmin, async (req, res) => {
    const result = await syncGoogleSheetLeads();
    if (result.success) {
        res.json(result);
    } else {
        res.status(500).json({ success: false, error: 'Google Sheet sync failed.' });
    }
});

// Generic Webhook Endpoint for Google Apps Script or Zapier push (Authenticated via Shared Secret)
app.post('/api/webhooks/google-sheets-lead', async (req, res) => {
    try {
        const expectedSecret = process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || process.env.META_VERIFY_TOKEN;
        if (!expectedSecret) {
            return res.status(503).json({ error: 'Webhook secret is not configured.' });
        }
        const providedSecret = String(
            req.headers['x-webhook-secret'] ||
            (req.headers['authorization'] && req.headers['authorization'].split(' ')[1]) ||
            ''
        );
        const secretMatch = providedSecret.length === expectedSecret.length &&
            crypto.timingSafeEqual(Buffer.from(providedSecret, 'utf8'), Buffer.from(expectedSecret, 'utf8'));
        if (!secretMatch) {
            return res.status(401).json({ error: 'Unauthorized webhook request.' });
        }

        const body = req.body || {};
        console.log('[Google Sheets Webhook] Verified lead payload received.');

        const name = (body.full_name || body.name || '').trim();
        const rawPhone = (body.phone_number || body.phone || '').replace(/^p:/i, '').trim();
        const email = (body.email || '').trim().toLowerCase();
        const destination = (body.form_name || body.destination || '').trim();
        const whenYatra = body.when_are_you_planning_your_yatra || body['when_are_you_planning_your_yatra?'] || '';
        const peopleInfo = body.how_many_people_are_planning_to_travel || body['how_many_people_are_planning_to_travel?'] || '';

        if (!name && !rawPhone) {
            return res.status(400).json({ error: 'Name or phone is required' });
        }

        const normalizePhone = (p) => (p || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10);
        const norm = normalizePhone(rawPhone);

        if (supabase) {
            // Paginated fetch to handle all existing leads for thorough dedup
            let allExisting = [];
            let pgOffset = 0;
            const PG_SIZE = 1000;
            while (true) {
                const { data: page } = await supabase.from('leads').select('name, phone, email').range(pgOffset, pgOffset + PG_SIZE - 1);
                if (!page || page.length === 0) break;
                allExisting = allExisting.concat(page);
                if (page.length < PG_SIZE) break;
                pgOffset += PG_SIZE;
            }

            const isDup = allExisting.some(l => {
                const existingNorm = normalizePhone(l.phone);
                if (norm.length >= 7 && existingNorm.length >= 7 && norm === existingNorm) return true;
                const existingEmail = (l.email || '').trim().toLowerCase();
                if (email && existingEmail && email === existingEmail) return true;
                const existingName = (l.name || '').trim().toLowerCase();
                if (name && existingName && name.toLowerCase() === existingName && (email === existingEmail || norm === existingNorm)) return true;
                return false;
            });

            if (isDup) {
                console.log(`[Google Sheets Webhook] Suppressed duplicate lead: ${name} (${rawPhone})`);
                return res.status(200).json({ success: true, duplicate: true, message: 'Duplicate lead suppressed' });
            }
        }

        let travelersNum = 1;
        const parsedInt = parseInt(peopleInfo, 10);
        if (!isNaN(parsedInt) && parsedInt > 0) travelersNum = parsedInt;

        const remarksArr = [];
        if (whenYatra) remarksArr.push(`Planning: ${whenYatra}`);
        if (peopleInfo) remarksArr.push(`Travelers Info: ${peopleInfo}`);
        const remarks = remarksArr.join(' | ');

        if (supabase) {
            const { data: newLead, error } = await supabase.from('leads').insert([{
                name: name || 'Meta Sheet Lead',
                phone: String(rawPhone || 'N/A').trim(),
                email: email || '',
                destination: destination || '',
                source: 'Meta Sheet Webhook',
                status: 'New',
                travelers: travelersNum,
                remarks: remarks,
                created_at: new Date().toISOString()
            }]).select('id').single();

            if (error) throw error;
            return res.status(201).json({ success: true, lead_id: newLead ? newLead.id : null });
        }

        res.status(200).json({ success: true });
    } catch (err) {
        console.error('[Google Sheets Webhook] Error:', err);
        res.status(500).json({ error: 'Webhook processing failed.' });
    }
});


// Start background periodic Google Sheet sync
// Delayed start (3 minutes after server start) so cold boot is instantaneous and never times out.
// Runs periodically every 30 minutes.
let _sheetSyncRunning = false;
async function safeSync() {
    if (_sheetSyncRunning) {
        console.log('[Google Sheet Sync] Skipped — previous sync still running.');
        return;
    }
    _sheetSyncRunning = true;
    try {
        await syncGoogleSheetLeads();
    } catch (err) {
        console.error('[Google Sheet Sync Failed]:', err);
    } finally {
        _sheetSyncRunning = false;
    }
}
setTimeout(safeSync, 3 * 60 * 1000); // 3 minutes after boot
setInterval(safeSync, 30 * 60 * 1000); // every 30 minutes



// ── Static Asset Caching ─────────────────────────────────────────────────────
// Serve images, videos, fonts and versioned CSS/JS with 1-year immutable cache.
// These files use cache-busting query strings (e.g. style.css?v=7.1) so it is
// safe to cache them for a very long time.
app.use('/assets', (req, res, next) => {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Vary', 'Accept-Encoding');
    next();
}, express.static(path.join(__dirname, 'assets')));

// Serve versioned CSS and JS with long-lived caching
app.use((req, res, next) => {
    const url = req.url.split('?')[0];
    if (/\.(css|js|webp|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|mp4|webm)$/.test(url)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Vary', 'Accept-Encoding');
    }
    next();
});

// Global Cache-Busting Middleware: Disable caching ONLY for HTML pages and API routes
app.use((req, res, next) => {
    const url = req.url.split('?')[0];
    // Skip caching headers for static file types already handled above
    if (/\.(css|js|webp|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|mp4|webm)$/.test(url)) {
        return next();
    }
    // HTML pages: allow short CDN caching with stale-while-revalidate
    if (!url.startsWith('/api/') && !url.startsWith('/admin')) {
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
    } else {
        // API and admin routes: no caching
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
    next();
});

// ── IndexNow Key File (Bing / ChatGPT SearchGPT instant indexing) ────────────
// Key file must be publicly accessible so Bing can verify site ownership.
app.get('/rudraanshyatra2026indexnowkey9f3a7b1c.txt', (req, res) => {
    res.type('text/plain').send('rudraanshyatra2026indexnowkey9f3a7b1c');
});

// IndexNow auto-ping function — call this after publishing/updating any page
// to push updates instantly to Bing (and therefore ChatGPT Search / SearchGPT / Yandex)
async function pingIndexNow(urls) {
    const key = process.env.INDEXNOW_KEY || 'rudraanshyatra2026indexnowkey9f3a7b1c';
    const host = 'rudraanshyatra.com';
    let urlList = Array.isArray(urls) ? urls : [urls];

    // Normalize URLs to absolute HTTPS format
    urlList = urlList.map(u => {
        if (!u) return null;
        if (typeof u !== 'string') return null;
        if (u.startsWith('http://') || u.startsWith('https://')) return u;
        return `https://${host}${u.startsWith('/') ? '' : '/'}${u}`;
    }).filter(Boolean);

    if (urlList.length === 0) return { success: false, error: 'No valid URLs provided' };

    const body = JSON.stringify({
        host,
        key,
        keyLocation: `https://${host}/${key}.txt`,
        urlList: urlList
    });

    try {
        const https = require('https');
        const options = {
            hostname: 'api.indexnow.org',
            path: '/indexnow',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(body)
            }
        };

        return await new Promise((resolve) => {
            const req = https.request(options, (res) => {
                let responseData = '';
                res.on('data', chunk => { responseData += chunk; });
                res.on('end', () => {
                    console.log(`[IndexNow] Submitted ${urlList.length} URL(s) to Bing IndexNow — Status: HTTP ${res.statusCode}`);
                    resolve({
                        success: res.statusCode === 200 || res.statusCode === 202,
                        status: res.statusCode,
                        urls: urlList,
                        response: responseData
                    });
                });
            });
            req.on('error', (e) => {
                console.error('[IndexNow] Ping failed:', e.message);
                resolve({ success: false, error: e.message, urls: urlList });
            });
            req.write(body);
            req.end();
        });
    } catch (e) {
        console.error('[IndexNow] Error during ping:', e.message);
        return { success: false, error: e.message, urls: urlList };
    }
}

// Dedicated API endpoint for instant indexing triggers (Authenticated + restricted to rudraanshyatra.com URLs)
app.post('/api/indexnow', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { urls, slug, url } = req.body || {};
        let targets = [];
        if (Array.isArray(urls)) {
            targets.push(...urls);
        } else if (url) {
            targets.push(url);
        } else if (slug) {
            const cleanSlug = sanitizeSlugStrict(slug);
            if (cleanSlug) {
                targets.push(`https://rudraanshyatra.com/blog/${cleanSlug}`);
                targets.push('https://rudraanshyatra.com/blogs');
                targets.push('https://rudraanshyatra.com/sitemap.xml');
            }
        }

        targets = targets
            .filter(u => typeof u === 'string' && u.startsWith('https://rudraanshyatra.com/'))
            .slice(0, 20);

        if (targets.length === 0) {
            return res.status(400).json({ error: 'Please provide valid rudraanshyatra.com urls, url, or slug to index.' });
        }

        const result = await pingIndexNow(targets);
        return res.json({ success: true, result });
    } catch (err) {
        console.error('[IndexNow API Error]', err);
        return res.status(500).json({ error: 'IndexNow submission failed.' });
    }
});

// Export for use in blog create/update routes
module.exports && (module.exports.pingIndexNow = pingIndexNow);

// Security Boundary: Block internal directories, dotfiles, server code, JSON data, and maintenance scripts before static serving
const PUBLIC_ROOT_JS_FILES = new Set(['app.js', 'app.min.js', 'blog-enhancers.js', 'sw.js']);
app.use((req, res, next) => {
    let reqPath = '/';
    try {
        reqPath = decodeURIComponent(req.path || '/');
    } catch (e) {
        return res.status(400).send('Bad Request');
    }
    const normalized = reqPath.replace(/\\/g, '/');
    const lower = normalized.toLowerCase();

    if (
        normalized.includes('..') ||
        (/\/\.[^/]/.test(lower) && !lower.startsWith('/.well-known/')) ||
        /^\/(node_modules|scripts|components|tmp|invoices|public)(\/|$)/.test(lower) ||
        lower === '/server.js' ||
        lower === '/package.json' ||
        lower === '/package-lock.json' ||
        lower === '/vercel.json' ||
        lower === '/reminders.json' ||
        (lower.endsWith('.json') && lower !== '/manifest.json' && lower !== '/data/treks.json' && lower !== '/.well-known/mcp/server-card.json') ||
        /\.(ps1|md|sh|log|env|bak|sql)$/i.test(lower)
    ) {
        return res.status(404).send('Not Found');
    }

    if (lower.endsWith('.js') && !lower.startsWith('/assets/')) {
        const baseName = lower.replace(/^\/+/, '');
        if (!PUBLIC_ROOT_JS_FILES.has(baseName)) {
            return res.status(404).send('Not Found');
        }
    }

    next();
});

// Serve remaining static files from the root directory with clean URL support (dotfiles explicitly denied)
app.use(express.static(__dirname, { extensions: ['html'], dotfiles: 'deny' }));

// Global Error Handling Middleware (never leak internal error details to clients)
app.use((err, req, res, next) => {
    console.error('Unhandled server error:', err);
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'File is too large. Maximum size allowed is 10MB.' });
        }
        return res.status(400).json({ error: 'Invalid file upload request.' });
    }
    if (err && err.message && err.message.includes('image uploads are permitted')) {
        return res.status(400).json({ error: err.message });
    }
    res.status(err.status || 500).json({ error: 'Internal Server Error' });
});


function resolvePublicHtmlDir() {
    // Resolve public_html directory (from hbuilds/versions/.../nodejs to domain docroot)
    const publicHtmlDir = path.resolve(__dirname, '../../../../public_html');
    if (
        !fs.existsSync(publicHtmlDir) ||
        path.resolve(publicHtmlDir) === path.resolve(__dirname) ||
        path.basename(publicHtmlDir).toLowerCase() !== 'public_html'
    ) {
        return null;
    }
    return publicHtmlDir;
}

/**
 * Remove static HTML, sitemap.xml, and server-card.json copies from public_html so
 * LiteSpeed/Passenger routes them through Express (preserving security headers, www 301s,
 * clean URL redirects, dynamic sitemap/blog SSR, CORS, Link headers, and Markdown negotiation).
 */
function removeShadowingFilesFromPublicHtml(publicHtmlDir = resolvePublicHtmlDir()) {
    const removed = [];
    if (!publicHtmlDir) return removed;

    const unlinkIfExists = (targetPath, label) => {
        try {
            const st = fs.lstatSync(targetPath);
            if (st.isFile() || st.isSymbolicLink()) {
                fs.unlinkSync(targetPath);
                removed.push(label);
            }
        } catch (err) {
            if (err && err.code !== 'ENOENT') {
                console.error(`[Static Sync] Failed to remove ${label} from public_html:`, err.message);
            }
        }
    };

    try {
        const entries = fs.readdirSync(publicHtmlDir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isFile() && !entry.isSymbolicLink()) continue;
            const lower = entry.name.toLowerCase();
            if (lower.endsWith('.html') || lower === 'index.html.disabled' || lower === 'sitemap.xml') {
                unlinkIfExists(path.join(publicHtmlDir, entry.name), entry.name);
            }
        }
    } catch (err) {
        console.error('[Static Sync] Error cleaning root files in public_html:', err.message);
    }

    const publicBlogDir = path.join(publicHtmlDir, 'blog');
    try {
        if (fs.existsSync(publicBlogDir)) {
            const blogEntries = fs.readdirSync(publicBlogDir, { withFileTypes: true });
            for (const entry of blogEntries) {
                if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.toLowerCase().endsWith('.html')) {
                    unlinkIfExists(path.join(publicBlogDir, entry.name), `blog/${entry.name}`);
                }
            }
            if (fs.readdirSync(publicBlogDir).length === 0) {
                fs.rmdirSync(publicBlogDir);
            }
        }
    } catch (err) {
        console.error('[Static Sync] Error cleaning blog files in public_html:', err.message);
    }

    unlinkIfExists(
        path.join(publicHtmlDir, '.well-known', 'mcp', 'server-card.json'),
        '.well-known/mcp/server-card.json'
    );

    if (removed.length > 0) {
        console.log(`[Static Sync] Removed ${removed.length} Express-managed files from public_html: ${removed.join(', ')}`);
    }
    return removed;
}

function syncStaticFiles() {
    const publicHtmlDir = resolvePublicHtmlDir();
    if (!publicHtmlDir) {
        const attemptedTarget = path.resolve(__dirname, '../../../../public_html');
        console.log(`[Static Sync] Public directory not found at: ${attemptedTarget}`);
        return { success: false, reason: 'directory_not_found', target: attemptedTarget };
    }

    console.log(`[Static Sync] Syncing static assets from ${__dirname} to ${publicHtmlDir}...`);
    const removedFiles = removeShadowingFilesFromPublicHtml(publicHtmlDir);
    const syncedFiles = [];

    // Helper to only copy files if missing or modified (prevents massive disk I/O lockup)
    const copyIfChanged = (src, dest) => {
        try {
            if (fs.existsSync(dest)) {
                const sStat = fs.statSync(src);
                const dStat = fs.statSync(dest);
                if (sStat.size === dStat.size && sStat.mtimeMs <= dStat.mtimeMs) {
                    return false; // already identical
                }
            }
            fs.copyFileSync(src, dest);
            return true;
        } catch (e) {
            return false;
        }
    };

    // 1. Sync ONLY non-HTML static root assets (CSS, allowlisted JS, robots/llms/indexnow TXT)
    // HTML pages and sitemap.xml are intentionally excluded so Express handles headers, redirects, SSR, and Markdown.
    try {
        const rootEntries = fs.readdirSync(__dirname, { withFileTypes: true });
        for (const entry of rootEntries) {
            if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase();
                if (['.css', '.js', '.txt'].includes(ext)) {
                    if (entry.name.startsWith('.')) continue;
                    if (ext === '.js' && !PUBLIC_ROOT_JS_FILES.has(entry.name)) continue;
                    const srcPath = path.join(__dirname, entry.name);
                    const destPath = path.join(publicHtmlDir, entry.name);
                    if (copyIfChanged(srcPath, destPath)) {
                        syncedFiles.push(entry.name);
                    }
                }
            }
        }
    } catch (err) {
        console.error('[Static Sync] Error reading root directory:', err);
    }

    // 2. Sync assets directory (images, fonts, videos, etc.)
    try {
        const syncDirRecursive = (src, dest) => {
            if (!fs.existsSync(src)) return;
            if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
            const entries = fs.readdirSync(src, { withFileTypes: true });
            for (const entry of entries) {
                const srcPath = path.join(src, entry.name);
                const destPath = path.join(dest, entry.name);
                if (entry.isDirectory()) {
                    syncDirRecursive(srcPath, destPath);
                } else if (entry.isFile()) {
                    if (copyIfChanged(srcPath, destPath)) {
                        syncedFiles.push(path.relative(__dirname, srcPath).replace(/\\/g, '/'));
                    }
                }
            }
        };
        syncDirRecursive(path.join(__dirname, 'assets'), path.join(publicHtmlDir, 'assets'));
    } catch (err) {
        console.error('[Static Sync] Error syncing assets directory:', err);
    }

    // 3. Sync public data/treks.json catalog
    try {
        const dataSrc = path.join(__dirname, 'data', 'treks.json');
        if (fs.existsSync(dataSrc)) {
            const dataDestDir = path.join(publicHtmlDir, 'data');
            if (!fs.existsSync(dataDestDir)) fs.mkdirSync(dataDestDir, { recursive: true });
            const dataDest = path.join(dataDestDir, 'treks.json');
            if (copyIfChanged(dataSrc, dataDest)) {
                syncedFiles.push('data/treks.json');
            }
        }
    } catch (err) {
        console.error('[Static Sync] Error syncing data/treks.json:', err);
    }

    console.log(`[Static Sync] Synced ${syncedFiles.length} updated assets, removed ${removedFiles.length} HTML files in ${publicHtmlDir}`);
    return { success: true, count: syncedFiles.length, syncedFiles, removedCount: removedFiles.length, removedFiles };
}

// Dedicated API endpoint for triggering static files sync (Admin JWT OR SYNC_STATIC_SECRET)
app.all('/api/sync-static', async (req, res, next) => {
    const syncSecret = process.env.SYNC_STATIC_SECRET || '';
    const hdrSecret = String(req.headers['x-sync-secret'] || '');
    if (syncSecret && hdrSecret.length === syncSecret.length &&
        crypto.timingSafeEqual(Buffer.from(hdrSecret, 'utf8'), Buffer.from(syncSecret, 'utf8'))) {
        return next();
    }
    return authenticateToken(req, res, () => requireAdmin(req, res, next));
}, (req, res) => {
    try {
        const result = syncStaticFiles();
        res.json(result);
    } catch (err) {
        console.error('[Sync API Error]', err);
        res.status(500).json({ error: 'Static sync failed.' });
    }
});

function startServerWithPublicCleanup(listenTarget, logMessage) {
    // Remove static HTML/sitemap copies from public_html before binding so / never bypasses Express
    try {
        removeShadowingFilesFromPublicHtml();
    } catch (e) {
        console.error('Error during pre-listen HTML cleanup:', e);
    }
    return app.listen(listenTarget, () => {
        console.log(logMessage);
        // Run static asset sync in the background so HTTP requests can respond immediately
        setTimeout(() => {
            try {
                syncStaticFiles();
            } catch (e) {
                console.error('Error during static files sync:', e);
            }
        }, 5000);
    });
}

// Support Phusion Passenger (Hostinger Node.js runner), Local Node.js, and Vercel
let serverInstance;
if (typeof (PhusionPassenger) !== 'undefined') {
    PhusionPassenger.configure({ autoInstall: false });
    serverInstance = startServerWithPublicCleanup('passenger', 'Server is running under Phusion Passenger');
} else if (!process.env.VERCEL) {
    serverInstance = startServerWithPublicCleanup(PORT, `Server is running on port ${PORT}`);
}

// Configure Keep-Alive timeouts for reverse proxies (Nginx / Hostinger CDN) to prevent 502/504 timeouts
if (serverInstance && typeof serverInstance.setTimeout === 'function') {
    serverInstance.keepAliveTimeout = 65000;
    serverInstance.headersTimeout = 66000;
}

// Required for Vercel serverless — must export the app
module.exports = app;
