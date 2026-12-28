import { htmlToText } from './browser';

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export async function searchWeb(query: string, fetchImpl: typeof fetch = fetch): Promise<SearchHit[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetchImpl(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
    headers: { 'user-agent': 'ALE-AI/0.1', accept: 'text/html' },
  });
  if (!response.ok) {
    throw new Error(`Web search failed with HTTP ${response.status}.`);
  }
  return parseDuckDuckGo(await response.text()).slice(0, 8);
}

export function parseDuckDuckGo(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const blocks = html.split(/class="result__body"|class="result /i).slice(1);
  for (const block of blocks) {
    const link = block.match(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      ?? block.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const href = decodeDuckUrl(link[1]);
    if (!/^https?:\/\//i.test(href)) continue;
    const title = htmlToText(link[2]).slice(0, 160);
    const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/i);
    const snippet = htmlToText(snippetMatch?.[1] ?? '').slice(0, 280);
    if (!title) continue;
    hits.push({ title, url: href, snippet });
  }
  return hits;
}

function decodeDuckUrl(href: string): string {
  try {
    const url = new URL(href, 'https://duckduckgo.com');
    const redirected = url.searchParams.get('uddg');
    return redirected ? decodeURIComponent(redirected) : url.toString();
  } catch {
    return href;
  }
}
