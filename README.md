# AI Context Transfer

![AI Context Transfer](assets/banner.jpg)

A tiny Chrome extension that exports your current chat (Claude.ai, ChatGPT, or Gemini) as a Markdown or CSV file — so when you hit a usage limit, you can hand the file to a new chat and keep going instead of waiting out the reset.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder (`AI-Context-Transfer`).
4. Pin the extension so its icon stays visible in the toolbar.

## Use it

1. Open your conversation on Claude.ai, ChatGPT, or Gemini.
2. Click the extension icon. The popup tells you whether it recognized the page.
3. Pick **Markdown** (recommended — reads cleanly and preserves code blocks) or **CSV**.
4. Click **Export & Download** to save a file, or **Copy to Clipboard** to paste it directly.
5. Start a new chat and either attach the downloaded file or paste the copied text as your first message. The export includes a short recap at the top plus the full transcript, so the new chat has everything it needs to continue.

### Why there's no "AI summary" option

Shrinking the export with an LLM-generated summary sounds appealing, but doing it well needs an actual API call — and Claude Pro / ChatGPT Plus subscriptions don't grant API access (they authenticate you to the chat web app via a session cookie, not to the developer API). Requiring a separate, pay-per-token API key would lock this feature out for almost everyone, and scripting your logged-in chat session to fake a summarization call risks tripping the site's abuse detection — not something this extension will do.

Instead, every export's Context Recap already tells the new chat to *read the transcript and digest it silently* rather than repeat it back — so the new session orients itself using its own (free, already-paid-for) reasoning instead of a separate pre-processing step. The file itself isn't smaller, but the new chat doesn't waste its first reply re-summarizing what it just read.

### Long conversations

Chat UIs only keep recently-viewed messages in the DOM and lazy-load older ones as you scroll up. Clicking Export nudges every scrollable panel on the page to the top (wheel events too, and clicks any "load earlier/more" control it finds) until the message count stops growing, an explicit "beginning of conversation" marker appears, or up to 90 seconds pass — with a progress bar and a live "N messages so far" counter in the popup. **Keep the popup open** until it reports success.

Note that most conversations don't actually need the full 90 seconds — the bar reflects a time *budget*, not a guaranteed duration, and finishes (and disappears) as soon as loading genuinely stops producing new messages. If the counter plateaus earlier than you expect, manually scroll to the very top of the conversation yourself first, then click Export — it just reads whatever's currently loaded.

### Claude.ai specifically: no guessed class names

Claude's assistant-message markup isn't documented and isn't stable across releases — an earlier version of this extension guessed a class name (`.font-claude-message`) that turned out to be wrong, which silently exported only your own messages and none of Claude's replies. The current version doesn't guess: it only trusts `[data-testid="user-message"]` (confirmed reliable) and uses it to structurally locate the shared container holding every turn, then reads every turn in that container regardless of what CSS classes Claude happens to be using. This should keep working even if Claude's styling changes, as long as the underlying `user-message` test id and the turn-list structure remain.

### If auto-detect doesn't find any messages

Site UIs change, and DeepSeek isn't auto-supported yet. As a universal fallback:

1. Click into the conversation and select the text you want (drag-select, or `Ctrl+A` inside the chat panel).
2. Click **Export Selected Text** in the popup.

This works on any site, not just the four listed above — it just doesn't split turns into user/assistant roles the way auto-detect does.

## How it works

- Clicking a button in the popup runs a short script on the *current tab only* (via Chrome's `activeTab`/`scripting` permissions) that reads the conversation DOM and returns plain text/Markdown.
- Before reading messages, the script finds the conversation's scrollable panel and repeatedly scrolls it to the top (waiting for older messages to load each time) until the message count stops growing — that's what pulls in the entire chat history, not just the current session's view.
- Everything happens locally in your browser. Nothing is sent to a server — the extension has no network permissions at all.
- Auto-detect selectors:
  - **Claude.ai:** `[data-testid="user-message"]` as the only trusted anchor; assistant turns are found structurally (see above), not by a guessed class name
  - **ChatGPT:** `[data-message-author-role]`
  - **Gemini:** `<user-query>` / `<model-response>` elements
  - **DeepSeek:** no stable selector yet — use Manual Selection

These are unofficial integrations against sites that don't provide an export API, so a UI redesign on any of them can break auto-detect. When that happens, Manual Selection still works.

## Files

```
manifest.json          Extension manifest (Manifest V3)
popup/popup.html        Popup UI
popup/popup.css         Popup styling
popup/popup.js          Format builders (Markdown/CSV), export/copy/manual logic
scripts/extract.js      Injected on click; reads the page DOM into {role, content} messages
icons/                  Toolbar icon (16/48/128 px) — the only images Chrome actually loads
assets/                 README banner and other marketing images (not used by the extension itself)
```

## Permissions

- `activeTab` + `scripting` — read the page only when you click a button, only on the tab you're viewing.
- `downloads` — save the exported file.

No `host_permissions`, no background scripts running on every page.
