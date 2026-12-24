#!/usr/bin/env node
import "./register-source.mjs";
const { openRepository } = await import("../src/server/db/index.ts");
const { seedPresetData } = await import("../src/server/db/seed.ts");
const TIMEOUT_MS = 20000;
const USER_AGENT = "FolioPresetVerifier/1.0";
const isNonEmptyString = value => typeof value === "string" && value.trim() !== "";
const ANSI = process.stdout.isTTY && !process.env.NO_COLOR;
const color = {
  green: (s) => (ANSI ? `\x1b[32m${s}\x1b[0m` : s),
  red: (s) => (ANSI ? `\x1b[31m${s}\x1b[0m` : s),
  yellow: (s) => (ANSI ? `\x1b[33m${s}\x1b[0m` : s),
  dim: (s) => (ANSI ? `\x1b[2m${s}\x1b[0m` : s),
  bold: (s) => (ANSI ? `\x1b[1m${s}\x1b[0m` : s),
};

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
async function fetchText(url, headers = {}) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json, application/atom+xml, application/xml, text/xml, */*',
      ...headers,
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  return { status: response.status, text };
}

function describeNetworkError(error) {
  const cause = error && error.cause;
  const code = cause && (cause.code || cause.name);
  const message = error && error.message ? error.message : String(error);
  return code ? `${message} (${code})` : message;
}

function result(status, detail) {
  return { status, detail: String(detail || '').replace(/\s+/g, ' ').trim() };
}
const PASS = (detail) => result('PASS', detail);
const FAIL = (detail) => result('FAIL', detail);
const BLOCKED = (detail) => result('BLOCKED', detail);

async function probeOpenAlex(sourceId) {
  const url = new URL(`https://api.openalex.org/sources/${encodeURIComponent(sourceId)}`);
  url.searchParams.set('select', 'id,display_name,issn_l,type,works_count');
  if (process.env.OPENALEX_API_KEY) url.searchParams.set('api_key', process.env.OPENALEX_API_KEY);
  try {
    const { status, text } = await fetchText(url.toString());
    if (status === 429 || status === 403) return BLOCKED(`OpenAlex HTTP ${status} (rate limited / budget exhausted)`);
    if (status !== 200) return FAIL(`HTTP ${status}: ${text.slice(0, 80)}`);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return FAIL(`non-JSON response: ${text.slice(0, 80)}`);
    }
    if (data.error) {
      const msg = String(data.error);
      if (/rate limit|budget|api key/i.test(msg)) return BLOCKED(`OpenAlex: ${msg.slice(0, 80)}`);
      return FAIL(`OpenAlex error: ${msg.slice(0, 80)}`);
    }
    if (!String(data.id || '').endsWith(`/${sourceId}`)) return FAIL(`ID mismatch (got ${data.id})`);
    if (!isNonEmptyString(data.display_name)) return FAIL('missing display_name');
    if (!(Number(data.works_count) > 0)) return FAIL(`works_count=${data.works_count}`);
    return PASS(`${data.display_name} | ${data.works_count} works${data.issn_l ? ` | ISSN ${data.issn_l}` : ''}`);
  } catch (error) {
    return FAIL(`network error: ${describeNetworkError(error)}`);
  }
}

async function probeDblp(venueKey) {
  const url = `https://dblp.org/search/venue/api?q=${encodeURIComponent(venueKey)}&format=json&h=10`;
  try {
    const { status, text } = await fetchText(url);
    if (/not a bot|anubis/i.test(text) && status >= 200 && status < 300) {
      return BLOCKED(`Anubis bot challenge (HTTP ${status}); DBLP key not live-confirmed`);
    }
    if (status !== 200) return FAIL(`HTTP ${status}: ${text.slice(0, 80)}`);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return FAIL(`non-JSON response: ${text.slice(0, 80)}`);
    }
    const hits = data?.result?.hits?.hit;
    const list = Array.isArray(hits) ? hits : hits ? [hits] : [];
    const matched = list.some((hit) => JSON.stringify(hit).includes(venueKey));
    if (!matched) {
      return FAIL(`no hit containing "${venueKey}" (hits=${list.length})`);
    }
    const info = list.find((hit) => JSON.stringify(hit).includes(venueKey))?.info;
    const label = info && (info.acronym || info.venue) ? `${info.acronym || ''}${info.acronym && info.venue ? ' - ' : ''}${info.venue || ''}` : venueKey;
    return PASS(`${label} (key ${venueKey})`);
  } catch (error) {
    return FAIL(`network error: ${describeNetworkError(error)}`);
  }
}

async function probeOpenReview(groupId) {
  const url = `https://api2.openreview.net/groups?id=${encodeURIComponent(groupId)}`;
  try {
    const { status, text } = await fetchText(url);
    if (status === 403 && /challenge/i.test(text)) return BLOCKED(`OpenReview challenge required (HTTP 403)`);
    if (status !== 200) return FAIL(`HTTP ${status}: ${text.slice(0, 80)}`);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return FAIL(`non-JSON response: ${text.slice(0, 80)}`);
    }
    const groups = Array.isArray(data.groups) ? data.groups : [];
    const group = groups.find((g) => g && g.id === groupId);
    if (!group) return FAIL(`group "${groupId}" not found (groups=${groups.length})`);
    return PASS(`OpenReview group ${group.id} verified`);
  } catch (error) {
    return FAIL(`network error: ${describeNetworkError(error)}`);
  }
}

async function probeArxiv(category) {
  const url =
    'https://export.arxiv.org/api/query?' +
    new URLSearchParams({
      search_query: `cat:${category}`,
      start: '0',
      max_results: '1',
      sortBy: 'submittedDate',
      sortOrder: 'descending',
    }).toString();
  try {
    const { status, text } = await fetchText(url);
    if (status === 429 || status === 503) return BLOCKED(`arXiv HTTP ${status} (rate limited / temporarily unavailable)`);
    if (status !== 200) return FAIL(`HTTP ${status}: ${text.slice(0, 80)}`);
    const entries = text.match(/<entry>/g) || [];
    if (entries.length === 0) return FAIL('no <entry> in Atom feed');
    const titleMatch = text.match(/<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '(untitled)';
    return PASS(`${entries.length} entry | cat:${category} | ${title.slice(0, 64)}`);
  } catch (error) {
    return FAIL(`network error: ${describeNetworkError(error)}`);
  }
}

async function probeHfPapers(endpoint) {
  try {
    const url = new URL(endpoint);
    url.searchParams.set('limit', '1');
    const { status, text } = await fetchText(url.toString());
    if (status === 429) return BLOCKED('HuggingFace HTTP 429 (rate limited)');
    if (status !== 200) return FAIL(`HTTP ${status}: ${text.slice(0, 80)}`);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return FAIL(`non-JSON response: ${text.slice(0, 80)}`);
    }
    if (!Array.isArray(data) || data.length === 0) return FAIL('empty daily_papers response');
    const item = data[0] || {};
    const paper = item.paper || item;
    const id = paper.id || paper.arxiv_id || '(no id)';
    const title = String(paper.title || item.title || '(untitled)').replace(/\s+/g, ' ').trim();
    return PASS(`sample ${id} | ${title.slice(0, 60)}`);
  } catch (error) {
    return FAIL(`network error: ${describeNetworkError(error)}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildOnlineChecks(venues) {
  const checks = [];
  const openalex = new Map();
  const dblp = new Map();
  const openreview = new Map();
  const arxiv = new Map();
  const hf = new Map();

  const push = (map, key, abbr) => {
    if (!map.has(key)) map.set(key, []);
    if (!map.get(key).includes(abbr)) map.get(key).push(abbr);
  };

  for (const venue of venues) {
    const cfg = venue.connectorConfig || {};
    switch (venue.connectorType) {
      case 'openalex':
        push(openalex, cfg.sourceId, venue.abbr);
        break;
      case 'dblp':
        push(dblp, cfg.venueKey, venue.abbr);
        break;
      case 'openreview':
        push(openreview, cfg.groupId, venue.abbr);
        break;
      case 'arxiv':
        for (const category of cfg.categories || ["cs.AI"]) push(arxiv, category, venue.abbr);
        break;
      case 'hf_papers':
        push(hf, cfg.endpoint, venue.abbr);
        break;
      default:
        break;
    }
  }

  for (const [sourceId, abbrs] of openalex) {
    checks.push({
      connector: 'OpenAlex',
      venue: abbrs.join(', '),
      target: sourceId,
      run: () => probeOpenAlex(sourceId),
      pacing: 120,
    });
  }
  for (const [groupId, abbrs] of openreview) {
    checks.push({
      connector: 'OpenReview',
      venue: abbrs.join(', '),
      target: groupId,
      run: () => probeOpenReview(groupId),
      pacing: 120,
    });
  }
  for (const [venueKey, abbrs] of dblp) {
    checks.push({
      connector: 'DBLP',
      venue: abbrs.join(', '),
      target: venueKey,
      run: () => probeDblp(venueKey),
      pacing: 200,
    });
  }
  for (const [category, abbrs] of arxiv) {
    checks.push({
      connector: 'arXiv',
      venue: abbrs.join(', '),
      target: `cat:${category}`,
      run: () => probeArxiv(category),
      pacing: 1000, // arXiv API etiquette: >= 1 request per second
    });
  }
  for (const [endpoint, abbrs] of hf) {
    checks.push({
      connector: 'HF Papers',
      venue: abbrs.join(', '),
      target: endpoint,
      run: () => probeHfPapers(endpoint),
      pacing: 120,
    });
  }
  return checks;
}

function truncate(value, max) {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function renderTable(rows) {
  const headers = ['Connector', 'Venue', 'Target', 'Status', 'Detail'];
  const widths = {
    Connector: Math.max(headers[0].length, ...rows.map((r) => r.connector.length)),
    Venue: Math.min(20, Math.max(headers[1].length, ...rows.map((r) => r.venue.length))),
    Target: Math.min(42, Math.max(headers[2].length, ...rows.map((r) => r.target.length))),
    Status: headers[3].length,
  };
  const pad = (value, width) => value + ' '.repeat(Math.max(0, width - value.length));
  const line = (cols) =>
    `${pad(cols[0], widths.Connector)}  ${pad(cols[1], widths.Venue)}  ${pad(cols[2], widths.Target)}  ${pad(cols[3], widths.Status)}  ${cols[4]}`;
  const sep = `${'-'.repeat(widths.Connector)}  ${'-'.repeat(widths.Venue)}  ${'-'.repeat(widths.Target)}  ${'-'.repeat(widths.Status)}  ${'-'.repeat(60)}`;

  console.log('');
  console.log(color.bold('Online API verification'));
  console.log(line(headers));
  console.log(sep);
  for (const row of rows) {
    const statusText =
      row.status === 'PASS' ? color.green(pad('PASS', widths.Status)) : row.status === 'FAIL' ? color.red(pad('FAIL', widths.Status)) : color.yellow(pad('BLOCKED', widths.Status));
    const detail = truncate(String(row.detail || ''), 110);
    console.log(
      `${pad(truncate(row.connector, widths.Connector), widths.Connector)}  ${pad(truncate(row.venue, widths.Venue), widths.Venue)}  ${pad(truncate(row.target, widths.Target), widths.Target)}  ${statusText}  ${detail}`,
    );
  }
}

async function runOnline(venues) {
  const checks = buildOnlineChecks(venues);
  const rows = [];
  let lastPacing = 0;
  for (const check of checks) {
    if (lastPacing > 0) await sleep(lastPacing);
    let probe;
    try {
      probe = await check.run();
    } catch (error) {
      probe = FAIL(`unexpected error: ${error && error.message ? error.message : error}`);
    }
    rows.push({
      connector: check.connector,
      venue: check.venue,
      target: check.target,
      status: probe.status,
      detail: probe.detail,
    });
    lastPacing = check.pacing || 0;
  }
  renderTable(rows);
  const passCount = rows.filter((r) => r.status === 'PASS').length;
  const failCount = rows.filter((r) => r.status === 'FAIL').length;
  const blockedCount = rows.filter((r) => r.status === 'BLOCKED').length;
  console.log('');
  console.log(
    `${color.bold('Online summary:')} ${color.green(`${passCount} PASS`)}, ${failCount > 0 ? color.red(`${failCount} FAIL`) : `${failCount} FAIL`}, ${blockedCount > 0 ? color.yellow(`${blockedCount} BLOCKED`) : `${blockedCount} BLOCKED`}`,
  );
  if (blockedCount > 0) {
    console.log(color.yellow('BLOCKED checks were not live-verified (upstream bot challenge or rate limit); see Detail column.'));
  }
  if (failCount > 0) {
    console.log(color.dim('Network failures on HF/OpenAlex may require a proxy; configure HTTPS_PROXY and NODE_USE_ENV_PROXY if necessary.'));
  }
  return failCount === 0;
}

// ---------------------------------------------------------------------------

const repo = openRepository(":memory:");
try {
  const result = seedPresetData(repo, process.argv.includes("--catalog"));
  if (result.venuesSkipped || result.directionsSkipped)
    throw new Error("发现重复的来源缩写或方向标识");
  console.log("已验证来源与方向", result.venuesInserted, result.directionsInserted);
  if (process.argv.includes("--online") && !(await runOnline(repo.listVenues())))
    process.exitCode = 1;
} finally {
  repo.close();
}
