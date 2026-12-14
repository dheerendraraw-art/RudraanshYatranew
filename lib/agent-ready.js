'use strict';

const fs = require('fs');
const path = require('path');

const SITE_ORIGIN = 'https://rudraanshyatra.com';
const PROTOCOL_VERSION = '2025-06-18';

/**
 * Build an RFC 8288 Link response header advertising machine-readable discovery endpoints.
 * @param {string} alternateMarkdownPath
 * @returns {string}
 */
function buildLinkHeader(alternateMarkdownPath = '/index.md') {
  return [
    '</llms.txt>; rel="llms-txt"; type="text/plain"',
    '</llms-full.txt>; rel="related"; type="text/plain"; title="Full LLM Knowledge Base"',
    `<${alternateMarkdownPath}>; rel="alternate"; type="text/markdown"`,
    '</.well-known/mcp/server-card.json>; rel="service-desc"; type="application/mcp-server-card+json"',
    '</sitemap.xml>; rel="sitemap"; type="application/xml"',
  ].join(', ');
}

const LINK_HEADER_VALUE = buildLinkHeader('/index.md');
const ADI_KAILASH_LINK_HEADER = buildLinkHeader('/adi-kailash.md');
const DARMA_VALLEY_LINK_HEADER = buildLinkHeader('/darma-valley.md');
const KHALIYA_TOP_LINK_HEADER = buildLinkHeader('/khaliya-top.md');

/**
 * Compute group discount percentage matching the website's Trip Planner Wizard.
 * @param {number} groupSize
 * @returns {number}
 */
function getGroupDiscountPercent(groupSize) {
  const n = Number(groupSize) || 1;
  if (n >= 8) return 10;
  if (n >= 5) return 5;
  if (n >= 3) return 3;
  return 0;
}

/**
 * Parse an HTTP Accept header and return true when text/markdown is preferred
 * (or requested with equal priority to text/html and q > 0).
 * @param {import('http').IncomingMessage | { headers?: Record<string, unknown> }} req
 * @returns {boolean}
 */
function acceptsMarkdown(req) {
  const rawAccept = req && req.headers ? req.headers.accept : '';
  if (typeof rawAccept !== 'string' || !rawAccept.trim()) {
    return false;
  }

  let markdownQ = 0;
  let htmlQ = 0;

  for (const part of rawAccept.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    const segments = trimmed.split(';').map((s) => s.trim().toLowerCase());
    const mediaType = segments[0];
    let q = 1;

    for (let i = 1; i < segments.length; i += 1) {
      if (segments[i].startsWith('q=')) {
        const parsed = parseFloat(segments[i].slice(2));
        if (!Number.isNaN(parsed)) {
          q = Math.max(0, Math.min(1, parsed));
        }
        break;
      }
    }

    if (mediaType === 'text/markdown' || mediaType === 'text/x-markdown') {
      markdownQ = Math.max(markdownQ, q);
    } else if (mediaType === 'text/html' || mediaType === 'application/xhtml+xml') {
      htmlQ = Math.max(htmlQ, q);
    }
  }

  return markdownQ > 0 && (htmlQ === 0 || markdownQ >= htmlQ);
}

/**
 * Load verified expedition data from data/treks.json.
 * @param {string} rootDir
 * @returns {Record<string, any>}
 */
function loadTreksData(rootDir) {
  const treksPath = path.join(rootDir, 'data', 'treks.json');
  const raw = fs.readFileSync(treksPath, 'utf8');
  return JSON.parse(raw);
}

/**
 * Build SEP-1649 MCP Server Card payload for /.well-known/mcp/server-card.json.
 * @returns {Record<string, any>}
 */
function getServerCard() {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    version: '1.0.0',
    protocolVersion: PROTOCOL_VERSION,
    name: 'com.rudraanshyatra/yatra-mcp',
    title: 'Rudraansh Yatra Himalayan Expedition & Pilgrimage MCP Server',
    description:
      'Read-only Model Context Protocol server for Rudraansh Yatra providing verified package pricing, altitudes, distances, group discounts, Inner Line Permit (ILP) rules, and refund policies across the Kumaon Himalayas.',
    websiteUrl: SITE_ORIGIN,
    documentationUrl: `${SITE_ORIGIN}/llms.txt`,
    serverInfo: {
      name: 'rudraanshyatra-yatra-mcp',
      title: 'Rudraansh Yatra MCP Server',
      version: '1.0.0',
    },
    transport: {
      type: 'streamable-http',
      endpoint: `${SITE_ORIGIN}/mcp`,
    },
    remotes: [
      {
        type: 'streamable-http',
        url: `${SITE_ORIGIN}/mcp`,
        supportedProtocolVersions: ['2025-06-18', '2025-03-26', '2024-11-05'],
      },
    ],
    capabilities: {
      tools: {
        listChanged: false,
      },
      resources: {
        subscribe: false,
        listChanged: false,
      },
      prompts: {
        listChanged: false,
      },
    },
    authentication: {
      required: false,
    },
  };
}

/**
 * Summarize a package entry from data/treks.json into a clean API/Markdown shape.
 * @param {Record<string, any>} pkg
 * @returns {Record<string, any>}
 */
function summarizePackage(pkg) {
  const prices = pkg.pricesByStartPoint || {};
  const startOptions = Object.entries(prices).map(([hub, info]) => ({
    startPointKey: hub,
    priceInr: info.priceInr,
    durationDays: info.durationDays,
    durationNights: info.durationNights,
    label: info.label,
  }));

  const minPriceInr = startOptions.reduce(
    (min, item) => (item.priceInr < min ? item.priceInr : min),
    Infinity
  );

  return {
    id: pkg.id,
    name: pkg.name,
    url: `${SITE_ORIGIN}${pkg.slug}`,
    startingPriceInr: Number.isFinite(minPriceInr) ? minPriceInr : null,
    startOptions,
    duration: pkg.duration || {},
    altitudes: pkg.altitudes || {},
    distances: pkg.distances || {},
    season: pkg.season || {},
    permitRequired: pkg.permitRequired || 'Verify directly with operator',
  };
}

/**
 * Render a clean, token-efficient Markdown representation of the homepage
 * directly from data/treks.json so facts stay consistent with the live site.
 * @param {Record<string, any>} treksData
 * @returns {string}
 */
function getHomepageMarkdown(treksData) {
  const packages = Object.values((treksData && treksData.packages) || {}).map(summarizePackage);
  const standardPolicy =
    (treksData &&
      treksData.refundPolicies &&
      treksData.refundPolicies['standard-kumaon-yatra']) ||
    null;

  const packageRows = packages
    .map((pkg) => {
      const priceText = pkg.startingPriceInr
        ? `INR ${pkg.startingPriceInr.toLocaleString('en-IN')}`
        : 'On request';
      const durationText = pkg.startOptions[0] ? pkg.startOptions[0].label : 'Custom';
      const urlText = `[View Itinerary](${pkg.url})`;
      return `| ${pkg.name} | ${priceText} | ${durationText} | ${pkg.permitRequired} | ${urlText} |`;
    })
    .join('\n');

  const cancellationLines = standardPolicy
    ? standardPolicy.cancellationTiers
        .map(
          (tier) =>
            `- **${tier.daysBeforeDeparture} days before departure**: ${tier.refundPercent}% refund (${tier.retainedPercent}% retained)`
        )
        .join('\n')
    : '- See [Refund Policy](https://rudraanshyatra.com/refund-policy)';

  return [
    '# Rudraansh Yatra — Adi Kailash, Om Parvat & Kumaon Himalayas Expeditions',
    '',
    '> Local Himalayan tour operator headquartered in Pithoragarh, Uttarakhand (founded 2015 by native mountaineer and THSC-certified expedition director Dheerendra Rautela). Direct ground handling with dedicated 4x4 vehicles, in-person Inner Line Permit (ILP) liaison, and Rung tribal homestay partnerships—zero middlemen.',
    '',
    `- **Canonical URL**: ${SITE_ORIGIN}/`,
    '- **Headquarters**: 1st Floor Above Maniram Punetha & Sons, Simalgair Bazaar, Pithoragarh, Uttarakhand 262501, India',
    '- **Phone / WhatsApp**: +91 7617617651',
    '- **Email**: info@rudraanshyatra.com',
    '- **Registrations**: MSME `UDYAM-UK-09-0012985` | Ministry of Tourism NIDHI `EUK000357`',
    `- **Data Last Audited**: ${(treksData && treksData.lastAudited) || '2026-12-06'}`,
    '',
    '## Verified Pilgrimage & Trek Packages',
    '',
    '| Package | Starting Price (PP) | Base Duration | Permit Requirement | Link |',
    '| --- | --- | --- | --- | --- |',
    packageRows,
    '',
    '## Group Discount Tiers',
    '',
    '- **1-2 travellers**: Standard tariff (0% group discount)',
    '- **3-4 travellers**: 3% group discount',
    '- **5-7 travellers**: 5% group discount',
    '- **8+ travellers**: 10% group discount',
    '',
    '## Cancellation & Refund Policy (`standard-kumaon-yatra`)',
    '',
    cancellationLines,
    standardPolicy && standardPolicy.advanceDepositPercent
      ? `- **Booking Deposit**: ${standardPolicy.advanceDepositPercent} advance (${standardPolicy.advanceRefundable ? 'refundable' : 'non-refundable'}; balance due ${standardPolicy.balanceDueDaysBeforeDeparture} days prior)`
      : '',
    '',
    '## Essential Guides & Sacred Temple Corridors',
    '',
    `- [FAQ & Fitness Guide](${SITE_ORIGIN}/faq)`,
    `- [What Is Included](${SITE_ORIGIN}/whats-included)`,
    `- [Contact & Custom Trip Planner](${SITE_ORIGIN}/contact)`,
    `- [Patal Bhuvaneshwar Cave Temple](${SITE_ORIGIN}/patal-bhuvaneshwar)`,
    `- [Jageshwar Dham](${SITE_ORIGIN}/jageshwar-dham)`,
    `- [Chitai Golu Devta](${SITE_ORIGIN}/chitai-golu-devta)`,
    `- [Kainchi Dham](${SITE_ORIGIN}/kainchi-dham)`,
    `- [All Travel Blogs & Advisories](${SITE_ORIGIN}/blogs)`,
    '',
    '## Agent & Machine-Readable Endpoints',
    '',
    `- **LLMs Summary**: ${SITE_ORIGIN}/llms.txt`,
    `- **Full LLM Knowledge Base**: ${SITE_ORIGIN}/llms-full.txt`,
    `- **MCP Server Card (SEP-1649)**: ${SITE_ORIGIN}/.well-known/mcp/server-card.json`,
    `- **Streamable HTTP MCP Endpoint**: ${SITE_ORIGIN}/mcp`,
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

/**
 * Render a concise, structured Markdown representation of /adi-kailash
 * directly from data/treks.json so package details remain verified and in sync.
 * @param {Record<string, any>} treksData
 * @returns {string}
 */
function getAdiKailashMarkdown(treksData) {
  const packages = (treksData && treksData.packages) || {};
  const adiKeys = [
    'adi-kailash-pithoragarh',
    'adi-kailash-patal-bhuvaneshwar',
    'adi-kailash-kathgodam',
    'adi-kailash-delhi',
  ];
  const rows = adiKeys
    .map((k) => packages[k])
    .filter(Boolean)
    .map((pkg) => {
      const s = summarizePackage(pkg);
      const firstHub = s.startOptions[0];
      const priceText = s.startingPriceInr
        ? `INR ${s.startingPriceInr.toLocaleString('en-IN')}`
        : 'On request';
      const durText = firstHub ? firstHub.label : 'Custom';
      return `| ${s.name} | ${priceText} | ${durText} | ${s.permitRequired} | [Itinerary](${s.url}) |`;
    })
    .join('\n');

  const standardPolicy =
    (treksData &&
      treksData.refundPolicies &&
      treksData.refundPolicies['standard-kumaon-yatra']) ||
    null;
  const refundLines = standardPolicy
    ? standardPolicy.cancellationTiers
        .map(
          (t) =>
            `- **${t.daysBeforeDeparture} days prior**: ${t.refundPercent}% refund (${t.retainedPercent}% retained)`
        )
        .join('\n')
    : `- See [Refund Policy](${SITE_ORIGIN}/refund-policy)`;

  return [
    '# Adi Kailash & Om Parvat Yatra 2027 — Rudraansh Yatra',
    '',
    '> Sacred Vyas Valley pilgrimage to Adi Kailash (Jyolingkong base at 4,570m / 15,000 ft), Parvati Sarovar (4,500m), and Om Parvat viewpoint (Nabidhang at 4,246m). Operated directly from Pithoragarh by Rudraansh Yatra with 4x4 Mahindra Boleros, Bhotiya homestays, portable oxygen, and 100% Dharchula SDM Inner Line Permit processing.',
    '',
    `- **Canonical URL**: ${SITE_ORIGIN}/adi-kailash`,
    '- **Direct Operator**: Rudraansh Yatra, Simalgair Bazaar, Pithoragarh, Uttarakhand 262501',
    '- **Phone / WhatsApp**: +91 7617617651 | **Email**: info@rudraanshyatra.com',
    '- **Best Season**: May–June (pre-monsoon) and September–October (post-monsoon)',
    `- **Data Last Audited**: ${(treksData && treksData.lastAudited) || '2026-12-06'}`,
    '',
    '## Available 2027 Adi Kailash Packages (4 Starting Options)',
    '',
    '| Package | Starting Price (PP) | Duration | Permit Requirement | Link |',
    '| --- | --- | --- | --- | --- |',
    rows,
    '',
    '## Route Highlights & Altitudes',
    '',
    '- **Pithoragarh Base**: 1,814m | **Dharchula**: 915m | **Gunji / Nabi Homestays**: 3,200m',
    '- **Jyolingkong (Adi Kailash Base & Parvati Sarovar)**: 4,570m (max trip elevation; drive-based with 100–300m gentle walks)',
    '- **Nabidhang (Om Parvat "ॐ" Viewpoint)**: 4,246m (Kalapani Kali Mata Temple enroute at 3,600m)',
    '- **Optional Heritage & Cave Extensions**: Patal Bhuvaneshwar Cave Temple, Haat Kalika Mata Mandir, Jageshwar Dham, Chitai Golu Devta, Kainchi Dham',
    '',
    '## Inner Line Permit (ILP) Document Checklist (Submit 15 Days Prior)',
    '',
    '1. Colour Aadhaar Card photocopy (both sides)',
    '2. Police Verification Certificate (PCC) from permanent address police station (or valid Passport)',
    '3. 4 recent passport-size photographs on white background',
    '4. MBBS Doctor Medical Fitness Certificate stamped for altitudes above 4,000m',
    '',
    '## Cancellation & Refund Policy (`standard-kumaon-yatra`)',
    '',
    refundLines,
    '',
    '## Group Discounts',
    '',
    '- **3–4 travellers**: 3% off | **5–7 travellers**: 5% off | **8+ travellers**: 10% off',
    '',
    '## Related Guides & Resources',
    '',
    `- [Complete Adi Kailash Guide](${SITE_ORIGIN}/blog/adi-kailash-yatra-complete-guide-2026)`,
    `- [Om Parvat Darshan Guide](${SITE_ORIGIN}/blog/om-parvat-darshan-complete-guide-2026)`,
    `- [Inner Line Permit Step-by-Step Guide](${SITE_ORIGIN}/blog/inner-line-permit-adi-kailash-2026-step-by-step)`,
    `- [Full Site Markdown Summary](${SITE_ORIGIN}/index.md) | [llms.txt](${SITE_ORIGIN}/llms.txt) | [MCP Endpoint](${SITE_ORIGIN}/mcp)`,
    '',
  ].join('\n');
}

/**
 * Render a concise, structured Markdown representation of /darma-valley
 * directly from data/treks.json so package tariffs, distances, and altitudes remain in sync.
 * @param {Record<string, any>} treksData
 * @returns {string}
 */
function getDarmaValleyMarkdown(treksData) {
  const packages = (treksData && treksData.packages) || {};
  const pkg = packages['darma-valley'] || {};
  const prices = pkg.pricesByStartPoint || {};
  const pith = prices.pithoragarh || { priceInr: 15000, label: '5 Days / 4 Nights' };
  const delhi = prices.delhi_dehradun || { priceInr: 24999, label: '5 Days / 4 Nights' };
  const dist = pkg.distances || {};

  const standardPolicy =
    (treksData &&
      treksData.refundPolicies &&
      treksData.refundPolicies['standard-kumaon-yatra']) ||
    null;
  const refundLines = standardPolicy
    ? standardPolicy.cancellationTiers
        .map(
          (t) =>
            `- **${t.daysBeforeDeparture} days prior**: ${t.refundPercent}% refund (${t.retainedPercent}% retained)`
        )
        .join('\n')
    : `- See [Refund Policy](${SITE_ORIGIN}/refund-policy)`;

  return [
    '# Darma Valley Exploration & Daktu Tour 2027 — Rudraansh Yatra',
    '',
    '> Authentic 5-day Himalayan journey into the Rung tribal villages of Darma Valley (Daktu at 3,100m, Tidang at 3,200m) facing the Panchachuli massif (Panchachuli II at 6,904m). Motorable by 4x4 Mahindra Bolero directly to Daktu with an optional 4 km hike to Panchachuli Base Camp meadow (3,475m+) and upper glacier ridge viewpoints (3,800–4,000m). Suitable for families and kids aged 8+.',
    '',
    `- **Canonical URL**: ${SITE_ORIGIN}/darma-valley`,
    '- **Direct Operator**: Rudraansh Yatra, Simalgair Bazaar, Pithoragarh, Uttarakhand 262501',
    '- **Phone / WhatsApp**: +91 7617617651 | **Email**: info@rudraanshyatra.com',
    '- **Best Season**: May–June (rhododendrons, crisp peaks) & September–November (clear autumn skies); closed Dec–April due to snow',
    `- **Data Last Audited**: ${(treksData && treksData.lastAudited) || '2026-12-06'}`,
    '',
    '## 2027 Package Pricing & Duration',
    '',
    '| Starting Hub | Price (Per Person) | Duration | Key Inclusions |',
    '| --- | --- | --- | --- |',
    `| Pithoragarh (via Kathgodam links) | INR ${Number(pith.priceInr || 15000).toLocaleString('en-IN')} | ${pith.label || '5 Days / 4 Nights'} | 4x4 Bolero, ILP, Rung homestays, veg meals, guide |`,
    `| Delhi NCR / Dehradun | INR ${Number(delhi.priceInr || 24999).toLocaleString('en-IN')} | ${delhi.label || '5 Days / 4 Nights'} | Delhi/Dehradun transfers, 4x4 Bolero, ILP, stays, meals, guide |`,
    '',
    '*Note: 5% GST, personal insurance, porter hire, and snacks are excluded.*',
    '',
    '## Verified Road Distance Matrix',
    '',
    '| Origin -> Destination | Distance | Drive Time | Notes |',
    '| --- | --- | --- | --- |',
    `| Dehradun -> Daktu Village | ~${dist.dehradunToDarmaRoadKm || 475} km | 16–18 hrs | Recommended 2-day route with Pithoragarh night halt |`,
    `| Delhi NCR -> Daktu Village | ~${dist.delhiToDarmaRoadKm || 550} km | 18–20 hrs | Overnight train to Kathgodam + 4x4 or direct drive |`,
    `| Kathgodam -> Daktu Village | ${dist.kathgodamToDarmaRoadKm || 320} km | 11–12 hrs | Direct pickup via Almora, Pithoragarh & Dharchula |`,
    `| Pithoragarh -> Daktu Village | ${dist.pithoragarhToDarmaTotalKm || 160} km | 6–7 hrs | ${dist.pithoragarhToDharchulaRoadKm || 95} km NH-9 to Dharchula + ${dist.dharchulaToDaktuRoadKm || 65} km 4x4 gorge drive |`,
    `| Dharchula -> Daktu / Tidang | ${dist.dharchulaToDaktuRoadKm || 65} km | 3.5–4.5 hrs | Rugged Dhauliganga gorge track; high-clearance 4x4 only |`,
    '| Munsiyari -> Darma Valley | 155 km | 6–6.5 hrs | Scenic Kumaon cross-valley mountain link via Thal & Ogla |',
    '',
    '## Altitudes, Villages & Family Suitability',
    '',
    '- **Pithoragarh**: 1,814m | **Dharchula (ILP Gate)**: 915m | **Baun**: 2,400m | **Sipu**: 2,800m',
    '- **Daktu / Duktu (Main Homestay Base)**: 3,100m (10,171 ft) — direct 4x4 access, carved wooden Rung houses',
    '- **Tidang (Highest Motorable Settlement)**: 3,200m (10,498 ft)',
    '- **Panchachuli Base Camp / Meola Glacier**: 4 km walk from Daktu (+375m to 3,475m meadow; upper glacier ridges reach 3,800–4,000m); optional, Easy-to-Moderate for village paths',
    '- **Kids & Seniors**: Appropriate for children aged 8+ and healthy seniors; zero mandatory trekking required',
    '',
    '## 5-Day / 4-Night Summary Itinerary',
    '',
    '1. **Day 1**: Pickup from Delhi / Dehradun (or assemble at Pithoragarh) -> overnight hotel in Pithoragarh.',
    '2. **Day 2**: Pithoragarh -> Dharchula (95 km, ILP verification) -> Daktu / Tidang Rung homestay (65 km 4x4 gorge track).',
    '3. **Day 3**: Village walks around Daktu & Tidang + optional 4 km hike to Panchachuli Base Camp meadow.',
    '4. **Day 4**: Himalayan sunrise -> drive back via Dharchula to Pithoragarh hotel.',
    '5. **Day 5**: Departure toward Delhi / Dehradun / Kathgodam railhead.',
    '',
    '## Cancellation & Refund Policy (`standard-kumaon-yatra`)',
    '',
    refundLines,
    '',
    '## Related Pages & Resources',
    '',
    `- [Panchachuli Peaks & Base Camp Guide](${SITE_ORIGIN}/panchachuli)`,
    `- [Adi Kailash & Om Parvat Yatra](${SITE_ORIGIN}/adi-kailash)`,
    `- [Khaliya Top Zero Point Trek](${SITE_ORIGIN}/khaliya-top)`,
    `- [Inner Line Permit 2027 Guide](${SITE_ORIGIN}/blog/inner-line-permit-adi-kailash-2026-step-by-step)`,
    `- [Homepage Markdown](${SITE_ORIGIN}/index.md) | [llms.txt](${SITE_ORIGIN}/llms.txt) | [MCP Endpoint](${SITE_ORIGIN}/mcp)`,
    '',
  ].join('\n');
}

/**
 * Render a concise, structured Markdown representation of /khaliya-top
 * directly from data/treks.json so tariffs, elevations, and trail distances stay synced.
 * @param {Record<string, any>} treksData
 * @returns {string}
 */
function getKhaliyaTopMarkdown(treksData) {
  const packages = (treksData && treksData.packages) || {};
  const pkg = packages['khaliya-top'] || {};
  const prices = pkg.pricesByStartPoint || {};
  const pith = prices.pithoragarh || { priceInr: 9500, label: '4 Days / 3 Nights' };
  const kath = prices.kathgodam || { priceInr: 18000, label: '5 Days / 4 Nights' };
  const delhi = prices.delhi_ncr || { priceInr: 22000, label: '5 Days / 4 Nights' };
  const dist = pkg.distances || {};

  const standardPolicy =
    (treksData &&
      treksData.refundPolicies &&
      treksData.refundPolicies['standard-kumaon-yatra']) ||
    null;
  const refundLines = standardPolicy
    ? standardPolicy.cancellationTiers
        .map(
          (t) =>
            `- **${t.daysBeforeDeparture} days prior**: ${t.refundPercent}% refund (${t.retainedPercent}% retained)`
        )
        .join('\n')
    : `- See [Refund Policy](${SITE_ORIGIN}/refund-policy)`;

  return [
    '# Khaliya Top Meadow & Zero Point Trek 2027 — Rudraansh Yatra',
    '',
    '> Scenic Kumaon alpine meadow trek near Munsiyari (2,200m) rising to Khaliya Top Ridge (3,500m / 11,483 ft) and Zero Point summit (3,700m / 12,140 ft). Easy-to-Moderate trail with 360-degree panoramas of Panchachuli I–V (6,904m), Rajrambha (6,537m), Hardeol (7,151m), Trishuli (7,074m), Nanda Kot (6,861m), and Nanda Devi (7,816m). No Inner Line Permit required.',
    '',
    `- **Canonical URL**: ${SITE_ORIGIN}/khaliya-top`,
    '- **Direct Operator**: Rudraansh Yatra, Simalgair Bazaar, Pithoragarh, Uttarakhand 262501',
    '- **Phone / WhatsApp**: +91 7617617651 | **Email**: info@rudraanshyatra.com',
    '- **Best Season**: Spring (Mar–Apr rhododendrons), Summer (May–Jun), Autumn (Sep–Nov clarity), Winter (Dec–Feb snow); closed Jul–Aug monsoon',
    `- **Data Last Audited**: ${(treksData && treksData.lastAudited) || '2026-12-06'}`,
    '',
    '## 2027 Package Pricing & Duration',
    '',
    '| Starting Hub | Price (Per Person) | Duration | Key Inclusions |',
    '| --- | --- | --- | --- |',
    `| Pithoragarh Base | INR ${Number(pith.priceInr || 9500).toLocaleString('en-IN')} | ${pith.label || '4 Days / 3 Nights'} | 4x4 Bolero, Munsiyari homestay, alpine camp + gear, veg meals, guide, forest pass |`,
    `| Kathgodam Railhead | INR ${Number(kath.priceInr || 18000).toLocaleString('en-IN')} | ${kath.label || '5 Days / 4 Nights'} | Kathgodam transfers, 4x4 Bolero, stays, alpine camp + gear, veg meals, guide |`,
    `| Delhi NCR | INR ${Number(delhi.priceInr || 22000).toLocaleString('en-IN')} | ${delhi.label || '5 Days / 4 Nights'} | Delhi NCR transfers, 4x4 Bolero, stays, alpine camp + gear, veg meals, guide |`,
    '',
    '*Note: 5% GST, personal trekking gear, porter hire, and travel insurance are excluded.*',
    '',
    '## Verified Distance & Elevation Breakdown',
    '',
    '| Trail Leg | Distance | Elevation Change | Notes |',
    '| --- | --- | --- | --- |',
    `| Munsiyari -> Balati Bend | ${Number(dist.munsiyariToBalatiDriveKm || 8).toFixed(1)} km drive | 2,200m -> 2,250m | 20–25 mins by 4x4 / taxi; Balati forest entry pass |`,
    `| Balati Bend -> KMVN Base Camp | ${dist.balatiToKmvnCampsiteKm || 4.5} km trek | 2,250m -> 3,250m (+1,000m) | 3–3.5 hrs (2.0 km oak stop + 2.5 km rhododendron climb) |`,
    `| KMVN Base Camp -> Khaliya Ridge | ${dist.kmvnCampsiteToKhaliyaRidgeKm || 1.5} km trek | 3,250m -> 3,500m | 50–60 mins across open alpine Bugyal slope |`,
    `| Khaliya Ridge -> Zero Point | ${dist.ridgeToZeroPointKm || 0.8} km trek | 3,500m -> 3,700m | 35–45 mins exposed rocky crest (2.3 km / +450m from base camp) |`,
    `| Total Ascent / Round-Trip | ${dist.oneWayTrekTotalKm || 6.8} km / ${dist.roundTripTrekKm || 13.6} km | +1,250m ridge / +1,450m Zero Point | 14.8 km total Munsiyari-to-Zero-Point (12.0 km round-trip to ridge) |`,
    '',
    '## Permits, Safety & Accommodation',
    '',
    '- **Permits**: No Inner Line Permit (ILP) required; only a standard Balati Forest Department eco-entry pass (organized by Rudraansh Yatra).',
    '- **Stays**: Munsiyari hotel/homestay + overnight alpine meadow tents with -10°C rated sleeping bags (or KMVN Alpine Rest House).',
    '- **Winter Gear**: Microspikes/crampons and snow gaiters provided on December–February snow batches.',
    '',
    '## Cancellation & Refund Policy (`standard-kumaon-yatra`)',
    '',
    refundLines,
    '- **Booking Advance**: 30–50% of total package cost paid at confirmation is non-refundable.',
    '',
    '## Related Pages & Resources',
    '',
    `- [Panchachuli Base Camp Trek](${SITE_ORIGIN}/panchachuli)`,
    `- [Darma Valley Exploration](${SITE_ORIGIN}/darma-valley)`,
    `- [Adi Kailash & Om Parvat Yatra](${SITE_ORIGIN}/adi-kailash)`,
    `- [Homepage Markdown](${SITE_ORIGIN}/index.md) | [llms.txt](${SITE_ORIGIN}/llms.txt) | [MCP Endpoint](${SITE_ORIGIN}/mcp)`,
    '',
  ].join('\n');
}

/**
 * Resolve a user-supplied package ID, slug, or keyword to an entry in data/treks.json.
 * @param {Record<string, any>} treksData
 * @param {string} query
 * @returns {Record<string, any> | null}
 */
function findPackage(treksData, query) {
  const packages = (treksData && treksData.packages) || {};
  if (!query || typeof query !== 'string') return null;

  const normalized = query.trim().toLowerCase().replace(/^\/+/, '');
  if (packages[normalized]) return packages[normalized];

  for (const pkg of Object.values(packages)) {
    const slugNorm = String(pkg.slug || '').toLowerCase().replace(/^\/+/, '');
    if (slugNorm === normalized || pkg.name.toLowerCase() === normalized) {
      return pkg;
    }
  }

  for (const pkg of Object.values(packages)) {
    const hay = `${pkg.id} ${pkg.slug} ${pkg.name}`.toLowerCase();
    if (hay.includes(normalized)) {
      return pkg;
    }
  }

  return null;
}

const MCP_TOOLS = [
  {
    name: 'list_yatra_packages',
    description:
      'List verified Kumaon Himalaya pilgrimage and trek packages operated by Rudraansh Yatra with prices, durations, starting points, altitudes, seasons, and permit requirements.',
    inputSchema: {
      type: 'object',
      properties: {
        search: {
          type: 'string',
          description:
            'Optional keyword or slug filter (e.g. "adi-kailash", "darma", "khaliya", "panchachuli", "patal").',
        },
        startPoint: {
          type: 'string',
          description:
            'Optional starting hub filter (e.g. "pithoragarh", "kathgodam", "delhi_ncr").',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_ilp_requirements',
    description:
      'Retrieve Inner Line Permit (ILP) requirements, border permit authority, best travel season, and closure windows for a specific Rudraansh Yatra destination.',
    inputSchema: {
      type: 'object',
      properties: {
        packageQuery: {
          type: 'string',
          description:
            'Package ID, slug, or destination name (e.g. "adi-kailash-pithoragarh", "darma-valley", "khaliya-top").',
        },
      },
      required: ['packageQuery'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'calculate_group_quote',
    description:
      'Calculate estimated per-person and total INR trip tariff for a verified Rudraansh Yatra package using official base pricing and group discounts (3-4 pax: 3%, 5-7 pax: 5%, 8+ pax: 10%).',
    inputSchema: {
      type: 'object',
      properties: {
        packageQuery: {
          type: 'string',
          description:
            'Package ID, slug, or name (e.g. "adi-kailash-pithoragarh", "darma-valley", "khaliya-top").',
        },
        startPoint: {
          type: 'string',
          description:
            'Preferred starting point key such as "pithoragarh", "kathgodam", "delhi_ncr", or "delhi_dehradun". Defaults to lowest base hub.',
        },
        groupSize: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Number of travellers in the group.',
        },
      },
      required: ['packageQuery', 'groupSize'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

function executeMcpTool(name, args, treksData) {
  const input = args && typeof args === 'object' ? args : {};

  if (name === 'list_yatra_packages') {
    const search = typeof input.search === 'string' ? input.search.trim().toLowerCase() : '';
    const startPoint =
      typeof input.startPoint === 'string' ? input.startPoint.trim().toLowerCase() : '';

    let items = Object.values(treksData.packages || {}).map(summarizePackage);
    if (search) {
      items = items.filter((p) =>
        `${p.id} ${p.name} ${p.url}`.toLowerCase().includes(search)
      );
    }
    if (startPoint) {
      items = items.filter((p) =>
        p.startOptions.some((opt) => opt.startPointKey.toLowerCase().includes(startPoint))
      );
    }

    return {
      ok: true,
      lastAudited: treksData.lastAudited,
      count: items.length,
      packages: items,
    };
  }

  if (name === 'get_ilp_requirements') {
    const pkg = findPackage(treksData, input.packageQuery);
    if (!pkg) {
      return {
        ok: false,
        error: `No package found matching "${input.packageQuery || ''}".`,
        availableIds: Object.keys(treksData.packages || {}),
      };
    }

    const requiresIlp = String(pkg.permitRequired || '').toLowerCase().includes('ilp') &&
      !String(pkg.permitRequired || '').toLowerCase().startsWith('none');

    return {
      ok: true,
      packageId: pkg.id,
      packageName: pkg.name,
      url: `${SITE_ORIGIN}${pkg.slug}`,
      requiresInnerLinePermit: requiresIlp,
      permitRequired: pkg.permitRequired,
      season: pkg.season || {},
      checklistIfIlpRequired: requiresIlp
        ? [
            'Government Photo ID (Aadhaar / Passport / Voter ID)',
            'Passport-size photographs',
            'Police Clearance Certificate (PCC) / Character Verification',
            'Medical Fitness Certificate stamped by an MBBS doctor',
            'Passport & valid Indian Visa required for foreign/OCI travellers',
          ]
        : ['Valid Government Photo ID'],
      contactForPermits: '+91 7617617651',
    };
  }

  if (name === 'calculate_group_quote') {
    const pkg = findPackage(treksData, input.packageQuery);
    if (!pkg) {
      return {
        ok: false,
        error: `No package found matching "${input.packageQuery || ''}".`,
        availableIds: Object.keys(treksData.packages || {}),
      };
    }

    const prices = pkg.pricesByStartPoint || {};
    const requestedHub =
      typeof input.startPoint === 'string' ? input.startPoint.trim().toLowerCase() : '';
    const availableHubs = Object.keys(prices);
    const chosenHub =
      availableHubs.find((k) => k.toLowerCase() === requestedHub) ||
      availableHubs.find((k) => requestedHub && k.toLowerCase().includes(requestedHub)) ||
      availableHubs[0];

    const hubInfo = prices[chosenHub];
    if (!hubInfo) {
      return {
        ok: false,
        error: `No pricing tiers configured for "${pkg.id}".`,
      };
    }

    const groupSize = Math.max(1, Math.min(50, Math.round(Number(input.groupSize) || 1)));
    const discountPercent = getGroupDiscountPercent(groupSize);
    const basePerPersonInr = Number(hubInfo.priceInr);
    const discountedPerPersonInr = Math.round(basePerPersonInr * (1 - discountPercent / 100));
    const totalEstimatedInr = discountedPerPersonInr * groupSize;

    return {
      ok: true,
      packageId: pkg.id,
      packageName: pkg.name,
      url: `${SITE_ORIGIN}${pkg.slug}`,
      startPoint: chosenHub,
      durationLabel: hubInfo.label,
      groupSize,
      basePricePerPersonInr: basePerPersonInr,
      groupDiscountPercent: discountPercent,
      estimatedPerPersonInr: discountedPerPersonInr,
      estimatedTotalInr: totalEstimatedInr,
      currency: 'INR',
      bookingContact: {
        phone: '+91 7617617651',
        email: 'info@rudraanshyatra.com',
        plannerUrl: `${SITE_ORIGIN}/#hero-planner-wizard`,
      },
    };
  }

  return null;
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: err };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function handleSingleRpc(msg, treksData, rootDir) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return jsonRpcError(msg ? msg.id : null, -32600, 'Invalid Request');
  }

  const isNotification = msg.id === undefined || msg.id === null;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

  switch (msg.method) {
    case 'initialize':
      return jsonRpcResult(msg.id, {
        protocolVersion: params.protocolVersion || PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'rudraanshyatra-yatra-mcp',
          title: 'Rudraansh Yatra MCP Server',
          version: '1.0.0',
        },
      });

    case 'notifications/initialized':
      return isNotification ? null : jsonRpcResult(msg.id, {});

    case 'ping':
      return jsonRpcResult(msg.id, {});

    case 'tools/list':
      return jsonRpcResult(msg.id, { tools: MCP_TOOLS });

    case 'tools/call': {
      const toolName = params.name;
      if (typeof toolName !== 'string' || !MCP_TOOLS.some((t) => t.name === toolName)) {
        return jsonRpcError(msg.id, -32602, `Unknown tool: ${toolName}`);
      }
      const outcome = executeMcpTool(toolName, params.arguments, treksData);
      return jsonRpcResult(msg.id, {
        content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }],
        structuredContent: outcome,
        isError: outcome && outcome.ok === false,
      });
    }

    case 'resources/list':
      return jsonRpcResult(msg.id, {
        resources: [
          {
            uri: 'rudraansh://home.md',
            name: 'Rudraansh Yatra Homepage (Markdown)',
            description: 'Token-efficient Markdown overview of packages, tariffs, and policies.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'rudraansh://llms.txt',
            name: 'Rudraansh Yatra llms.txt',
            description: 'Curated directory of Rudraansh Yatra expeditions and temple guides.',
            mimeType: 'text/plain',
          },
          {
            uri: 'rudraansh://treks.json',
            name: 'Verified Trek & Yatra Dataset',
            description: 'Structured pricing, altitude, distance, and refund data.',
            mimeType: 'application/json',
          },
        ],
      });

    case 'resources/read': {
      const uri = params.uri;
      if (uri === 'rudraansh://home.md') {
        return jsonRpcResult(msg.id, {
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: getHomepageMarkdown(treksData),
            },
          ],
        });
      }
      if (uri === 'rudraansh://llms.txt') {
        const text = fs.readFileSync(path.join(rootDir, 'llms.txt'), 'utf8');
        return jsonRpcResult(msg.id, {
          contents: [{ uri, mimeType: 'text/plain', text }],
        });
      }
      if (uri === 'rudraansh://treks.json') {
        const text = fs.readFileSync(path.join(rootDir, 'data', 'treks.json'), 'utf8');
        return jsonRpcResult(msg.id, {
          contents: [{ uri, mimeType: 'application/json', text }],
        });
      }
      return jsonRpcError(msg.id, -32602, `Unknown resource URI: ${uri}`);
    }

    case 'prompts/list':
      return jsonRpcResult(msg.id, { prompts: [] });

    default:
      if (isNotification) return null;
      return jsonRpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

function setMcpCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version'
  );
}

/**
 * Express handler for Streamable HTTP MCP requests at /mcp.
 */
function handleMcpRequest(req, res, rootDir) {
  setMcpCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method === 'GET') {
    const accept = String((req.headers && req.headers.accept) || '');
    if (accept.includes('text/event-stream')) {
      return res.status(405).json({
        error: 'Method Not Allowed',
        message: 'Stateless Streamable HTTP MCP server; use POST /mcp with JSON-RPC 2.0.',
      });
    }
    return res.status(200).json({
      server: getServerCard().serverInfo,
      protocolVersion: PROTOCOL_VERSION,
      transport: 'streamable-http',
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
      serverCard: `${SITE_ORIGIN}/.well-known/mcp/server-card.json`,
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  let treksData;
  try {
    treksData = loadTreksData(rootDir);
  } catch (err) {
    return res.status(500).json(jsonRpcError(null, -32603, 'Failed to load package dataset'));
  }

  const body = req.body;
  if (!body || (typeof body !== 'object' && !Array.isArray(body))) {
    return res.status(400).json(jsonRpcError(null, -32700, 'Invalid JSON-RPC payload'));
  }

  if (Array.isArray(body)) {
    const responses = body
      .map((item) => handleSingleRpc(item, treksData, rootDir))
      .filter((r) => r !== null);
    if (responses.length === 0) {
      return res.status(202).end();
    }
    return res.status(200).json(responses);
  }

  const response = handleSingleRpc(body, treksData, rootDir);
  if (response === null) {
    return res.status(202).end();
  }
  return res.status(200).json(response);
}

function decodeHtmlEntitiesSimple(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&bull;|&middot;/gi, '•')
    .replace(/&#8377;/gi, '₹')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}

function inlineHtmlToMarkdown(fragment) {
  let out = String(fragment || '');
  out = out.replace(/<i\b[^>]*class=["'][^"']*fa-[^"']*["'][^>]*>[\s\S]*?<\/i>/gi, '');
  out = out.replace(/<a\b[^>]*href=(["'])([^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, __, href, label) => {
    const cleanLabel = decodeHtmlEntitiesSimple(label.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    let absUrl = String(href || '').trim();
    if (absUrl.startsWith('/')) absUrl = `${SITE_ORIGIN}${absUrl}`;
    if (!cleanLabel) return absUrl;
    return `[${cleanLabel}](${absUrl})`;
  });
  out = out.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, t) => {
    const inner = t.replace(/\s+/g, ' ').trim();
    return inner ? `**${inner}**` : '';
  });
  out = out.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, t) => {
    const inner = t.replace(/\s+/g, ' ').trim();
    return inner ? `*${inner}*` : '';
  });
  out = out.replace(/<br\s*\/?>/gi, ' / ');
  out = out.replace(/<[^>]+>/g, '');
  return decodeHtmlEntitiesSimple(out).replace(/\s+/g, ' ').trim();
}

function htmlTableToMarkdown(tableHtml) {
  const rows = [];
  const rowMatches = String(tableHtml || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const m of rowMatches) {
    const cells = [];
    const cellMatches = m[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi);
    for (const c of cellMatches) {
      cells.push(inlineHtmlToMarkdown(c[1]).replace(/\|/g, '\\|'));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalizeRow = (r) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };
  const header = normalizeRow(rows[0]);
  const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = rows.slice(1).map(normalizeRow);
  return `\n${[header, sep, ...body].join('\n')}\n`;
}

/**
 * Convert a rendered blog HTML document into token-efficient Markdown for AI agents.
 * @param {string} html
 * @param {string} canonicalUrl
 * @returns {string}
 */
function htmlToBlogMarkdown(html, canonicalUrl) {
  const raw = String(html || '').replace(/\r\n/g, '\n');
  const extractMeta = (attr, val) => {
    const re = new RegExp(`<meta\\b[^>]*\\b${attr}=(["'])${val}\\1[^>]*>`, 'i');
    const tag = (raw.match(re) || [])[0] || '';
    const cm = tag.match(/\bcontent=(["'])([\s\S]*?)\1/i);
    return cm ? decodeHtmlEntitiesSimple(cm[2].trim()) : '';
  };

  const h1Match = raw.match(/<h1\b[^>]*class=["'][^"']*(?:blog-detail-title|hero-title)[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
    || raw.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const titleMatch = raw.match(/<title>([\s\S]*?)<\/title>/i);
  const heading = decodeHtmlEntitiesSimple((h1Match ? h1Match[1] : (titleMatch ? titleMatch[1] : '')).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  const desc = extractMeta('name', 'description');
  const published = extractMeta('property', 'article:published_time');
  const modified = extractMeta('property', 'article:modified_time');
  const author = extractMeta('property', 'article:author') || extractMeta('name', 'author') || 'Dheerendra Rautela';

  let bodySlice = raw
    .replace(/<!--\s*SHARED:HEADER:START\s*-->[\s\S]*?<!--\s*SHARED:HEADER:END\s*-->/gi, '')
    .replace(/<!--\s*SHARED:FOOTER:START\s*-->[\s\S]*?<!--\s*SHARED:FOOTER:END\s*-->/gi, '');
  const bodyStartMatch = bodySlice.match(/<(?:div|article)\b[^>]*class=["'][^"']*(?:blog-detail-body|blog-body)[^"']*["'][^>]*>/i);
  if (bodyStartMatch) {
    bodySlice = bodySlice.slice(bodyStartMatch.index + bodyStartMatch[0].length);
    const cutIdx = bodySlice.search(/<!--\s*Author Bio Box|<div\b[^>]*class=["'][^"']*author-bio-box|<\/article>|<aside\b/i);
    if (cutIdx !== -1) bodySlice = bodySlice.slice(0, cutIdx);
  }

  bodySlice = bodySlice
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div\b[^>]*class=["'][^"']*ry-table-scroll-hint[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');

  // Convert tables first before stripping structural tags
  bodySlice = bodySlice.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tbl) => htmlTableToMarkdown(tbl));
  bodySlice = bodySlice
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, (_, h) => `\n\n## ${inlineHtmlToMarkdown(h)}\n\n`)
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, (_, h) => `\n\n### ${inlineHtmlToMarkdown(h)}\n\n`)
    .replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, (_, h) => `\n\n#### ${inlineHtmlToMarkdown(h)}\n\n`)
    .replace(/<p\b[^>]*class=["'][^"']*blog-bullet[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi, (_, p) => `\n- ${inlineHtmlToMarkdown(p)}`)
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, li) => `\n- ${inlineHtmlToMarkdown(li)}`)
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, p) => {
      const txt = inlineHtmlToMarkdown(p);
      return txt ? `\n\n${txt}\n\n` : '';
    });

  // Preserve remaining block boundaries inside KPI grids / cards
  bodySlice = bodySlice
    .replace(/<\/(?:div|section|header|blockquote)>/gi, '\n')
    .replace(/<(?:div|section|ul|ol|figure|figcaption|picture|source|img)[^>]*>/gi, '')
    .replace(/<a\b[^>]*href=(["'])([^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, __, href, label) => {
      const cleanLabel = decodeHtmlEntitiesSimple(label.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      let absUrl = String(href || '').trim();
      if (absUrl.startsWith('/')) absUrl = `${SITE_ORIGIN}${absUrl}`;
      return cleanLabel ? `[${cleanLabel}](${absUrl})` : absUrl;
    })
    .replace(/<[^>]+>/g, '');

  const cleanBody = decodeHtmlEntitiesSimple(bodySlice)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const metaParts = [`Author: ${author}`];
  if (published) metaParts.push(`Published: ${published.slice(0, 10)}`);
  if (modified) metaParts.push(`Updated: ${modified.slice(0, 10)}`);

  return [
    `# ${heading}`,
    '',
    `> Canonical URL: ${canonicalUrl}`,
    `> ${metaParts.join(' | ')}`,
    desc ? `> Summary: ${desc}` : '',
    '',
    cleanBody,
    '',
    '---',
    `- [All Travel Diaries](${SITE_ORIGIN}/blogs)`,
    `- [Adi Kailash & Om Parvat Packages](${SITE_ORIGIN}/adi-kailash)`,
    `- [Contact Rudraansh Yatra](${SITE_ORIGIN}/contact)`,
    '',
  ]
    .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''))
    .join('\n');
}

module.exports = {
  LINK_HEADER_VALUE,
  ADI_KAILASH_LINK_HEADER,
  DARMA_VALLEY_LINK_HEADER,
  KHALIYA_TOP_LINK_HEADER,
  buildLinkHeader,
  MCP_TOOLS,
  acceptsMarkdown,
  loadTreksData,
  getServerCard,
  getHomepageMarkdown,
  getAdiKailashMarkdown,
  getDarmaValleyMarkdown,
  getKhaliyaTopMarkdown,
  htmlToBlogMarkdown,
  handleMcpRequest,
  setMcpCorsHeaders,
};
