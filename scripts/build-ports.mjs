#!/usr/bin/env node
// Render the port cards from each catthode repository's .catthode.json.
//
//   node scripts/build-ports.mjs <template.html> <output.html> [--local <dir>]
//   node scripts/build-ports.mjs --check <.catthode.json>
//
// --local reads metadata from <dir>/<repo>/.catthode.json to preview unpushed changes.
// --check validates one metadata file, as each theme repository does before triggering a build.
// GITHUB_TOKEN, when set, raises the GitHub API rate limit.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ORG = 'catthode';
const MIN_CARDS = 20;
const START = '<!-- ports:start -->';
const END = '<!-- ports:end -->';
const INDENT = '        ';

const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

const text = (value, field, max) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new Error(`${field} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
};

const httpsUrl = (value, field) => {
  const url = new URL(text(value, field, 500));
  if (url.protocol !== 'https:') throw new Error(`${field} must be an https URL`);
  return url.href;
};

// Validate metadata and return the normalized card fields.
export function parsePort(meta) {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) throw new Error('metadata must be a JSON object');
  if (meta.hidden === true) return null;

  const name = text(meta.name, 'name', 60);
  let icon;
  if (meta.icon?.glyph !== undefined) {
    icon = { glyph: text(meta.icon.glyph, 'icon.glyph', 4) };
  } else {
    const svg = meta.icon?.svg;
    const viewBox = text(svg?.viewBox, 'icon.svg.viewBox', 40);
    const path = text(svg?.path, 'icon.svg.path', 4000);
    if (!/^[\d.\s-]+$/.test(viewBox)) throw new Error('icon.svg.viewBox must be numeric');
    if (!/^[MmLlHhVvCcSsQqTtAaZz\d.,\s-]+$/.test(path)) throw new Error('icon.svg.path must be SVG path data');
    icon = { viewBox, path, evenodd: svg.fillRule === 'evenodd' };
  }

  const installText = text(meta.install?.text, 'install.text', 500);
  const copy = meta.install?.copy === null ? null : text(meta.install?.copy ?? installText, 'install.copy', 500);
  if (meta.links !== undefined && !Array.isArray(meta.links)) throw new Error('links must be an array');
  const links = (meta.links ?? []).map((link, i) => ({
    label: text(link?.label, `links[${i}].label`, 40),
    href: httpsUrl(link?.href, `links[${i}].href`),
  }));

  return {
    name,
    description: text(meta.description, 'description', 300),
    keywords: text(meta.keywords ?? name.toLowerCase(), 'keywords', 200),
    icon,
    installText,
    copy,
    links,
  };
}

function cardHtml(port, repoUrl) {
  const icon = port.icon.glyph !== undefined
    ? `<div class="card-icon card-glyph" aria-hidden="true">${escapeHtml(port.icon.glyph)}</div>`
    : `<div class="card-icon" aria-hidden="true"><svg viewBox="${port.icon.viewBox}" width="32" height="32" fill="currentColor"${port.icon.evenodd ? ' fill-rule="evenodd"' : ''} aria-hidden="true" focusable="false"><path d="${port.icon.path}"/></svg></div>`;

  const row = [];
  if (port.copy !== null) row.push(`<button class="copy-btn" data-copy="${escapeHtml(port.copy)}">Copy</button>`);
  for (const link of [...port.links, { label: 'Repo →', href: repoUrl }]) {
    row.push(`<a class="card-link" href="${escapeHtml(link.href)}" target="_blank" rel="noopener">${escapeHtml(link.label)}</a>`);
  }

  return [
    `<article class="card" data-name="${escapeHtml(port.keywords)}">`,
    `  ${icon}`,
    `  <h3>${escapeHtml(port.name)}</h3>`,
    `  <p>${escapeHtml(port.description)}</p>`,
    `  <pre class="install"><code>${escapeHtml(port.installText)}</code></pre>`,
    '  <div class="card-row">',
    ...row.map((line) => `    ${line}`),
    '  </div>',
    '</article>',
  ].map((line) => INDENT + line).join('\n');
}

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GET ${url}: HTTP ${response.status}`);
  return response.text();
}

async function readLocal(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function build(template, output, localRoot) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'catthode-site-build' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const repos = JSON.parse(await fetchJson(`https://api.github.com/orgs/${ORG}/repos?type=public&per_page=100`, headers));
  if (!Array.isArray(repos) || repos.length >= 100) throw new Error('Unexpected repository listing');

  const cards = [];
  await Promise.all(repos.filter((repo) => !repo.archived && !repo.fork).map(async (repo) => {
    const raw = localRoot
      ? await readLocal(join(localRoot, repo.name, '.catthode.json'))
      : await fetchJson(`https://raw.githubusercontent.com/${repo.full_name}/${repo.default_branch}/.catthode.json`);
    if (raw === null) return;
    try {
      const port = parsePort(JSON.parse(raw));
      if (port) cards.push({ stars: repo.stargazers_count, name: port.name, html: cardHtml(port, repo.html_url) });
    } catch (error) {
      console.log(`::warning title=Skipped ${repo.name}::${error.message}`);
    }
  }));

  if (cards.length < MIN_CARDS) throw new Error(`Only ${cards.length} ports found; expected at least ${MIN_CARDS}`);
  cards.sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));

  const page = await readFile(template, 'utf8');
  const start = page.indexOf(START);
  const end = page.indexOf(END);
  if (start < 0 || end < start) throw new Error('Template is missing the ports markers');
  await writeFile(output, `${page.slice(0, start + START.length)}\n${cards.map((card) => card.html).join('\n')}\n${INDENT}${page.slice(end)}`);
  console.log(`Rendered ${cards.length} ports`);
}

const args = process.argv.slice(2);
if (args[0] === '--check' && args.length === 2) {
  parsePort(JSON.parse(await readFile(args[1], 'utf8')));
  console.log(`${args[1]} is valid`);
} else if (args.length === 2 || (args.length === 4 && args[2] === '--local')) {
  await build(args[0], args[1], args[3]);
} else {
  console.error('Usage: build-ports.mjs <template.html> <output.html> [--local <dir>] | --check <.catthode.json>');
  process.exit(2);
}
