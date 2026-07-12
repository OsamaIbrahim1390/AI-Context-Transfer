const PLATFORMS = [
  { key: 'claude', label: 'Claude.ai', test: (h) => h.includes('claude.ai'), reliable: true },
  { key: 'chatgpt', label: 'ChatGPT', test: (h) => h.includes('chatgpt.com') || h.includes('chat.openai.com'), reliable: true },
  { key: 'gemini', label: 'Gemini', test: (h) => h.includes('gemini.google.com'), reliable: true },
  { key: 'deepseek', label: 'DeepSeek', test: (h) => h.includes('deepseek.com'), reliable: false },
];

let currentFormat = 'md';
let activeTabId = null;

function truncate(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max).trim() + '…';
}

function roleLabel(role) {
  if (role === 'user') return 'You';
  if (role === 'assistant') return 'Assistant';
  return 'Transcript';
}

function buildMarkdown(data) {
  const { platform, title, url, messages } = data;
  const now = new Date().toISOString();
  const distinctRoles = new Set(messages.map((m) => m.role));
  const hasRoles = distinctRoles.has('user') || distinctRoles.has('assistant');

  let md = `# Conversation Export${title ? ' — ' + title : ''}\n\n`;
  md += `- **Platform:** ${platform}\n`;
  md += `- **Source URL:** ${url}\n`;
  md += `- **Exported:** ${now}\n`;
  md += `- **Messages:** ${messages.length}\n\n`;

  md += `## Context Recap\n\n`;
  md += `> This conversation is continuing in a new chat session because the previous one hit a usage limit. Read the full transcript below and digest it internally — don't repeat it back to me. Just reply with a one-line confirmation that you're up to speed, then wait for my next message.\n\n`;

  if (hasRoles) {
    const first = messages.find((m) => m.role === 'user');
    if (first) {
      md += `**Original request:**\n> ${truncate(first.content, 600).replace(/\n/g, '\n> ')}\n\n`;
    }
    const lastTwo = messages.slice(-2);
    if (lastTwo.length) {
      md += `**Most recent exchange:**\n\n`;
      for (const m of lastTwo) {
        md += `- **${roleLabel(m.role)}:** ${truncate(m.content, 400).replace(/\n/g, ' ')}\n`;
      }
      md += `\n`;
    }
  }

  md += `---\n\n## Full Transcript\n\n`;
  for (const m of messages) {
    md += `### ${roleLabel(m.role)}\n\n${m.content}\n\n`;
  }
  return md.trim() + '\n';
}

function csvEscape(value) {
  const s = String(value);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function buildCSV(data) {
  const rows = [['index', 'role', 'content']];
  data.messages.forEach((m, i) => rows.push([i + 1, m.role, m.content]));
  return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}

function filenameFor(platform, format) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const safePlatform = platform.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `context-${safePlatform}-${ts}.${format}`;
}

function detectPlatform(url) {
  try {
    const host = new URL(url).hostname;
    return PLATFORMS.find((p) => p.test(host)) || null;
  } catch (e) {
    return null;
  }
}

function setStatus(mode, text) {
  const statusEl = document.getElementById('status');
  const dot = document.getElementById('statusDot');
  const label = document.getElementById('statusText');
  statusEl.classList.remove('ok', 'warn');
  if (mode) statusEl.classList.add(mode);
  label.textContent = text;
}

function setResult(mode, text) {
  const el = document.getElementById('resultMsg');
  el.classList.remove('ok', 'warn');
  if (mode) el.classList.add(mode);
  el.textContent = text;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function extractFromPage() {
  const results = await chrome.scripting.executeScript({
    target: { tabId: activeTabId },
    files: ['scripts/extract.js'],
  });
  return results && results[0] ? results[0].result : null;
}

async function extractFromSelection() {
  const results = await chrome.scripting.executeScript({
    target: { tabId: activeTabId },
    func: () => {
      const text = (window.getSelection ? window.getSelection().toString() : '').trim();
      return { ok: text.length > 0, platform: 'Manual Selection', title: document.title || '', url: location.href, text };
    },
  });
  const raw = results && results[0] ? results[0].result : null;
  if (!raw) return null;
  return {
    ok: raw.ok,
    platform: raw.platform,
    title: raw.title,
    url: raw.url,
    messages: raw.ok ? [{ role: 'transcript', content: raw.text }] : [],
  };
}

function download(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const blobUrl = URL.createObjectURL(blob);
  chrome.downloads.download({ url: blobUrl, filename, saveAs: false }, () => {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  });
}

function setBusy(isBusy) {
  ['exportBtn', 'copyBtn', 'manualBtn', 'fmtMd', 'fmtCsv'].forEach((id) => {
    document.getElementById(id).disabled = isBusy;
  });
}

// Mirrors extract.js's own scan time budget, purely so the bar's fill speed
// roughly tracks reality. It isn't a guaranteed completion time — most chats
// finish (and the bar disappears) well before the bar would ever fill.
const SCAN_BUDGET_MS = 90000;

function setProgress(fraction) {
  const wrap = document.getElementById('progressWrap');
  const bar = document.getElementById('progressBar');
  if (fraction === null) {
    wrap.hidden = true;
    bar.style.width = '4%';
    return;
  }
  wrap.hidden = false;
  bar.style.width = `${Math.min(100, Math.max(4, fraction * 100))}%`;
}

async function runExport({ manual, copyOnly }) {
  setBusy(true);
  setResult(null, manual ? 'Reading selection…' : 'Scanning conversation…');
  if (!manual) setProgress(0);

  const onProgress = (msg) => {
    if (msg && msg.type === 'act-progress') {
      const secs = Math.round((msg.elapsedMs || 0) / 1000);
      setResult(null, `Loading full history… ${msg.count} message(s) so far (${secs}s, pass ${msg.round}). Keep this popup open.`);
      setProgress((msg.elapsedMs || 0) / SCAN_BUDGET_MS);
    }
  };
  chrome.runtime.onMessage.addListener(onProgress);

  try {
    const data = manual ? await extractFromSelection() : await extractFromPage();
    if (!data || !data.ok || !data.messages.length) {
      setResult('warn', manual
        ? '⚠ No text is selected on the page. Select the conversation text first.'
        : '⚠ No messages detected automatically. Try "Export Selected Text" below instead.');
      return;
    }

    const content = currentFormat === 'md' ? buildMarkdown(data) : buildCSV(data);

    if (copyOnly) {
      await navigator.clipboard.writeText(content);
      setResult('ok', `✅ Copied ${data.messages.length} message(s) (full history) to clipboard.`);
      return;
    }

    const mimeType = currentFormat === 'md' ? 'text/markdown' : 'text/csv';
    const filename = filenameFor(data.platform, currentFormat);
    download(content, filename, mimeType);
    setResult('ok', `✅ Exported ${data.messages.length} message(s), full history → ${filename}`);
  } catch (err) {
    setResult('warn', `⚠ Export failed: ${err.message || err}`);
  } finally {
    chrome.runtime.onMessage.removeListener(onProgress);
    setBusy(false);
    setProgress(null);
  }
}

function initFormatToggle() {
  const mdBtn = document.getElementById('fmtMd');
  const csvBtn = document.getElementById('fmtCsv');
  const select = (format) => {
    currentFormat = format;
    mdBtn.classList.toggle('active', format === 'md');
    csvBtn.classList.toggle('active', format === 'csv');
  };
  mdBtn.addEventListener('click', () => select('md'));
  csvBtn.addEventListener('click', () => select('csv'));
}

async function init() {
  initFormatToggle();

  document.getElementById('exportBtn').addEventListener('click', () => runExport({ manual: false, copyOnly: false }));
  document.getElementById('copyBtn').addEventListener('click', () => runExport({ manual: false, copyOnly: true }));
  document.getElementById('manualBtn').addEventListener('click', () => runExport({ manual: true, copyOnly: false }));

  const tab = await getActiveTab();
  if (!tab || !tab.url) {
    setStatus('warn', 'Could not read the active tab. Use Manual Selection below.');
    return;
  }
  activeTabId = tab.id;

  const platform = detectPlatform(tab.url);
  if (!platform) {
    setStatus('warn', 'Unsupported page. Auto-detect works on Claude.ai, ChatGPT, and Gemini — or use Manual Selection below on any site.');
    return;
  }
  if (!platform.reliable) {
    setStatus('warn', `${platform.label} detected, but auto-detect isn't reliable there yet — use Manual Selection below.`);
    return;
  }
  setStatus('ok', `Detected: ${platform.label}`);
}

document.addEventListener('DOMContentLoaded', init);
