(async () => {
  const htmlToMarkdown = (root) => {
    const walk = (n) => {
      if (n.nodeType === Node.TEXT_NODE) return n.textContent;
      if (n.nodeType !== Node.ELEMENT_NODE) return '';
      const tag = n.tagName.toLowerCase();
      if (tag === 'button' || tag === 'svg' || n.getAttribute('aria-hidden') === 'true') return '';
      const childText = () => Array.from(n.childNodes).map(walk).join('');
      switch (tag) {
        case 'pre': {
          const codeEl = n.querySelector('code');
          const langMatch = codeEl && codeEl.className.match(/language-(\w+)/);
          const lang = langMatch ? langMatch[1] : '';
          const code = (codeEl || n).textContent.replace(/\n$/, '');
          return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
        }
        case 'code':
          return n.closest('pre') ? n.textContent : '`' + n.textContent + '`';
        case 'strong':
        case 'b':
          return '**' + childText() + '**';
        case 'em':
        case 'i':
          return '*' + childText() + '*';
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6': {
          const level = Number(tag[1]);
          return `\n\n${'#'.repeat(level)} ${childText().trim()}\n\n`;
        }
        case 'li': {
          const parent = n.parentElement;
          const ordered = parent && parent.tagName.toLowerCase() === 'ol';
          const idx = ordered ? Array.from(parent.children).indexOf(n) + 1 : null;
          return `\n${ordered ? idx + '.' : '-'} ${childText().trim()}`;
        }
        case 'ul':
        case 'ol':
          return `\n${childText()}\n`;
        case 'p':
        case 'div':
          return `\n\n${childText()}\n\n`;
        case 'br':
          return '\n';
        case 'a': {
          const href = n.getAttribute('href') || '';
          return `[${childText()}](${href})`;
        }
        default:
          return childText();
      }
    };
    return walk(root)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  const nodesFrom = (selector) => {
    try {
      return Array.from(document.querySelectorAll(selector));
    } catch (e) {
      return [];
    }
  };

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const reportProgress = (count, round, elapsedMs) => {
    try {
      const p = chrome.runtime.sendMessage({ type: 'act-progress', count, round, elapsedMs });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  };

  // Every scrollable ancestor of a message node, plus the document itself.
  // We don't try to guess which one "is" the real conversation scroller —
  // some apps scroll an inner div, some scroll the whole page, some do both —
  // so every round nudges all of them.
  const getScrollCandidates = (fromEl) => {
    const found = [];
    let el = fromEl.parentElement;
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el);
      const scrollable = style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay';
      if (scrollable && el.scrollHeight - el.clientHeight > 20) found.push(el);
      el = el.parentElement;
    }
    found.push(document.scrollingElement || document.documentElement);
    return found;
  };

  const scrollAllToTop = (candidates) => {
    for (const c of candidates) {
      c.scrollTop = 0;
      c.dispatchEvent(new Event('scroll', { bubbles: true }));
      try {
        c.dispatchEvent(new WheelEvent('wheel', { deltaY: -1000, bubbles: true, cancelable: true }));
      } catch (e) {}
    }
  };

  // Some chat UIs load older messages via an explicit "Load earlier" control
  // instead of (or in addition to) infinite scroll. Find and click one if present.
  const LOAD_MORE_RE = /load (earlier|more|previous|older)|show (earlier|more|previous|older)|view (earlier|more|previous|older)|older messages/i;
  const clickLoadMoreIfPresent = (scope) => {
    const clickable = scope.querySelectorAll('button, [role="button"], a');
    for (const el of clickable) {
      const text = (el.textContent || '').trim();
      if (text && text.length < 60 && LOAD_MORE_RE.test(text) && el.offsetParent !== null) {
        el.click();
        return true;
      }
    }
    return false;
  };

  // Some platforms show explicit "beginning of conversation" copy once fully
  // loaded — a much more reliable stop signal than "count stopped growing"
  // when it's present.
  const CONVO_START_RE = /beginning of (your |this )?conversation|start of (the |your )?conversation|this is the start/i;
  const conversationStartVisible = (scope) => {
    try {
      return CONVO_START_RE.test((scope.innerText || '').slice(0, 4000));
    } catch (e) {
      return false;
    }
  };

  // Chat UIs only keep recent messages in the DOM and lazy-load older ones as
  // you scroll up — sometimes 40-50+ batches for a long-running conversation.
  // Keep nudging every scrollable candidate and clicking any "load more"
  // control until the message count stops growing, an explicit "beginning of
  // conversation" marker appears, or a generous time budget runs out.
  const loadFullHistory = async (anchorEl, getCount) => {
    const candidates = getScrollCandidates(anchorEl);
    const scope = document.querySelector('main') || document.body;
    let lastCount = getCount();
    let stableRounds = 0;
    const requiredStable = 5;
    const maxDurationMs = 90000;
    const start = Date.now();
    let round = 0;

    while (Date.now() - start < maxDurationMs) {
      round++;
      scrollAllToTop(candidates);
      clickLoadMoreIfPresent(scope);
      await pause(800);

      const count = getCount();
      reportProgress(count, round, Date.now() - start);

      if (conversationStartVisible(scope)) break;

      if (count === lastCount) {
        stableRounds++;
        if (stableRounds >= requiredStable) break;
      } else {
        stableRounds = 0;
      }
      lastCount = count;
    }

    candidates[0].scrollTop = candidates[0].scrollHeight;
  };

  const extractWithSelector = async (combinedSelector, classify) => {
    let nodes = nodesFrom(combinedSelector);
    if (nodes.length) {
      await loadFullHistory(nodes[0], () => document.querySelectorAll(combinedSelector).length);
      nodes = nodesFrom(combinedSelector);
    }
    return nodes.map((n) => ({ role: classify(n), content: htmlToMarkdown(n) }));
  };

  // Claude's assistant-message class name isn't documented and drifts across
  // releases, so instead of guessing it we only trust the one selector known
  // to work (`user-message`) and use it to structurally locate the shared
  // container that holds every turn: the lowest common ancestor of the first
  // and last user message. Every direct child of that container is then one
  // turn, in order — user or assistant, classified by whether it contains a
  // user-message node — with no dependence on Claude's assistant markup at all.
  const extractClaude = async () => {
    const userSelector = '[data-testid="user-message"]';
    let userNodes = nodesFrom(userSelector);
    if (!userNodes.length) return [];

    await loadFullHistory(userNodes[0], () => document.querySelectorAll(userSelector).length);
    userNodes = nodesFrom(userSelector);

    if (userNodes.length === 1) {
      let el = userNodes[0];
      for (let i = 0; i < 3 && el.parentElement; i++) el = el.parentElement;
      const turns = [{ role: 'user', content: htmlToMarkdown(userNodes[0]) }];
      const next = el.nextElementSibling;
      if (next && !next.querySelector(userSelector) && next.textContent.trim()) {
        turns.push({ role: 'assistant', content: htmlToMarkdown(next) });
      }
      return turns;
    }

    const ancestors = (el) => {
      const chain = [];
      for (let cur = el; cur; cur = cur.parentElement) chain.push(cur);
      return chain;
    };
    const first = userNodes[0];
    const last = userNodes[userNodes.length - 1];
    const lastAncestors = new Set(ancestors(last));
    const listContainer = ancestors(first).find((el) => lastAncestors.has(el)) || document.body;

    if (listContainer === document.body || listContainer === document.documentElement) {
      // Structural detection failed to find a real turn-list container;
      // degrade to user messages only rather than emitting garbage.
      return userNodes.map((n) => ({ role: 'user', content: htmlToMarkdown(n) }));
    }

    const turnEls = Array.from(listContainer.children).filter((el) => el.textContent.trim().length > 0);
    return turnEls.map((el) => ({
      role: el.querySelector(userSelector) ? 'user' : 'assistant',
      content: htmlToMarkdown(el),
    }));
  };

  const host = location.hostname;
  let platform = 'Unknown';
  let messages = [];

  if (host.includes('claude.ai')) {
    platform = 'Claude';
    messages = await extractClaude();
  } else if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) {
    platform = 'ChatGPT';
    messages = await extractWithSelector(
      '[data-message-author-role]',
      (n) => (n.getAttribute('data-message-author-role') === 'user' ? 'user' : 'assistant')
    );
  } else if (host.includes('gemini.google.com')) {
    platform = 'Gemini';
    messages = await extractWithSelector(
      'user-query, model-response',
      (n) => (n.tagName.toLowerCase() === 'user-query' ? 'user' : 'assistant')
    );
  } else if (host.includes('deepseek.com')) {
    platform = 'DeepSeek';
    // No stable selector known for DeepSeek's chat UI yet; caller falls back to Manual Selection.
  }

  messages = messages
    .map((m) => ({ role: m.role, content: (m.content || '').trim() }))
    .filter((m) => m.content.length > 0);

  return {
    ok: messages.length > 0,
    platform,
    title: document.title || '',
    url: location.href,
    messages,
  };
})();
