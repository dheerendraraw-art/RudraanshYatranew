'use strict';

const fs = require('fs');
const path = require('path');

const SITE_ORIGIN = 'https://rudraanshyatra.com';
const PROTOCOL_VERSION = '2025-06-18';

/**
 * RFC 8288 Link response header advertising machine-readable discovery endpoints.
 */
const LINK_HEADER_VALUE = [
  '</llms.txt>; rel="llms-txt"; type="text/plain"',
  '</llms-full.txt>; rel="related"; type="text/plain"; title="Full LLM Knowledge Base"',
  '</index.md>; rel="alternate"; type="text/markdown"',
  '</.well-known/mcp/server-card.json>; rel="service-desc"; type="application/mcp-server-card+json"',
  '</sitemap.xml>; rel="sitemap"; type="application/xml"',
].join(', ');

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
    '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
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

module.exports = {
  LINK_HEADER_VALUE,
  MCP_TOOLS,
  acceptsMarkdown,
  loadTreksData,
  getServerCard,
  getHomepageMarkdown,
  handleMcpRequest,
  setMcpCorsHeaders,
};
