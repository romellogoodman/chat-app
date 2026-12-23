// Keyword search over chats: titles and message text, in the page. Every word of the query has to
// start a word somewhere in the chat (so "reg iso" finds "Regex for ISO dates"). A chat whose title
// holds the words ranks above one where they're only in the messages; newer wins ties. A plain scan
// is quick enough for a few thousand chats. No embeddings: what people type here is words they
// remember from the chat, which keywords find.
import type { Chat } from "./types";

export type SearchEntry = { chat: Chat; title: string; body: string; parts: Part[] };
/** Where one message's text starts in `body`. */
type Part = { start: number; messageId: string };
export type SearchHit = {
  chat: Chat;
  /** Where the words were found. */
  inTitle: boolean;
  /** Message text around the first match (missing when the title matched and no message did). */
  snippet?: { text: string; marks: [number, number][] };
  /** The message the snippet is from, for opening the chat there. */
  messageId?: string;
};

/** Lower-cased text for a chat, made once per open of the search box. Long chats are capped. */
const BODY_CAP = 400_000;
export function indexChats(chats: Chat[]): SearchEntry[] {
  return chats.map((chat) => {
    let body = "";
    const parts: Part[] = [];
    for (const m of chat.messages) {
      if (body.length > BODY_CAP) break;
      if (!m.content) continue;
      parts.push({ start: body.length, messageId: m.id });
      body += m.content.replace(/\s+/g, " ") + "   ";
    }
    return { chat, title: chat.title.toLowerCase(), body, parts };
  });
}

/** Which message to open a hit at: the first that holds every word found in the messages, else
 *  the one with the first word found. */
function matchIn({ body, parts }: SearchEntry, res: RegExp[], first: number) {
  const found = res.filter((re) => re.test(body));
  for (let i = 0; i < parts.length; i++) {
    const text = body.slice(parts[i].start, parts[i + 1]?.start ?? body.length);
    if (!found.every((re) => re.test(text))) continue;
    return { at: parts[i].start + Math.min(...found.map((re) => re.exec(text)!.index)), part: parts[i] };
  }
  return { at: first, part: parts.findLast((p) => p.start <= first) };
}

export function queryTerms(q: string) {
  return [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
}

/** A term at the start of a word. */
const termRe = (t: string, flags = "iu") =>
  new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, flags);

/** Where the terms start a word in `text`, as [start, end) pairs in order. */
export function matchRanges(text: string, terms: string[]): [number, number][] {
  return terms
    .flatMap((t) => [...text.matchAll(termRe(t, "giu"))].map((m): [number, number] => [m.index, m.index + m[0].length]))
    .sort((a, b) => a[0] - b[0]);
}

export function searchChats(entries: SearchEntry[], q: string, limit = 50): SearchHit[] {
  const terms = queryTerms(q);
  if (!terms.length) return [];
  const res = terms.map((t) => termRe(t));
  const scored: { hit: SearchHit; score: number; entry: SearchEntry; first: number }[] = [];
  for (const e of entries) {
    let score = 0;
    let titleAll = true;
    let firstBody = -1;
    let ok = true;
    for (const re of res) {
      const inTitle = re.test(e.title);
      const m = re.exec(e.body);
      if (!inTitle && !m) {
        ok = false;
        break;
      }
      if (inTitle) score += 10;
      else titleAll = false;
      if (m) {
        score += 1;
        if (firstBody < 0 || m.index < firstBody) firstBody = m.index;
      }
    }
    if (!ok) continue;
    if (titleAll) score += 20;
    scored.push({ score, entry: e, first: firstBody, hit: { chat: e.chat, inTitle: titleAll } });
  }
  scored.sort((a, b) => b.score - a.score || b.hit.chat.updatedAt - a.hit.chat.updatedAt);
  // Only the hits that are shown are worth finding a message for.
  return scored.slice(0, limit).map(({ hit, entry, first }) => {
    if (first < 0) return hit;
    const { at, part } = matchIn(entry, res, first);
    return { ...hit, snippet: snippet(entry.body, at, terms), messageId: part?.messageId };
  });
}

/** About 140 characters of message text around `at`, with every term's matches marked. */
function snippet(body: string, at: number, terms: string[]) {
  let start = Math.max(0, at - 40);
  let end = Math.min(body.length, at + 110);
  // Stay inside one message.
  const before = body.lastIndexOf(" ", at);
  if (before >= start) start = before + 2;
  const after = body.indexOf(" ", at);
  if (after >= 0 && after < end) end = after - 1;
  // Start and end on word boundaries.
  if (start > 0 && body[start - 1] !== " " && body[start - 1] !== " ") {
    const sp = body.indexOf(" ", start);
    if (sp >= 0 && sp < at) start = sp + 1;
  }
  if (end < body.length) {
    const sp = body.lastIndexOf(" ", end);
    if (sp > at) end = sp;
  }
  const lead = start > 0 && body[start - 2] !== " " ? "…" : "";
  const tail = end < body.length && body[end + 1] !== " " ? "…" : "";
  const raw = body.slice(start, end).trim();
  const text = lead + raw + tail;
  const marks = matchRanges(raw, terms).map(([s, e]): [number, number] => [s + lead.length, e + lead.length]);
  return { text, marks };
}
