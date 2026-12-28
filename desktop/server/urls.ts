const SITE_ALIASES: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  google: 'https://www.google.com',
  github: 'https://github.com',
  wikipedia: 'https://www.wikipedia.org',
  amazon: 'https://www.amazon.com',
  instagram: 'https://www.instagram.com',
  reddit: 'https://www.reddit.com',
  twitch: 'https://www.twitch.tv',
  spotify: 'https://open.spotify.com',
  gmail: 'https://mail.google.com',
  netflix: 'https://www.netflix.com',
  x: 'https://x.com',
  twitter: 'https://x.com',
  facebook: 'https://www.facebook.com',
  whatsapp: 'https://web.whatsapp.com',
  outlook: 'https://outlook.live.com',
  bing: 'https://www.bing.com',
};

export function normalizeWebsite(raw: string): string {
  const trimmed = raw.trim().replace(/[),.;!?]+$/g, '');
  if (!trimmed) throw new Error('Enter a website name or URL.');
  const alias = SITE_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(trimmed)) return `https://${trimmed}`;
  if (/^[a-z0-9-]{2,40}$/i.test(trimmed) && SITE_ALIASES[trimmed.toLowerCase()]) return SITE_ALIASES[trimmed.toLowerCase()];
  throw new Error(`I could not turn "${raw}" into a website address.`);
}

export function extractWebsiteTarget(text: string): string | null {
  const url = text.match(/https?:\/\/\S+/i)?.[0];
  if (url) return normalizeWebsite(url);
  const domain = text.match(/\b([a-z0-9][a-z0-9-]*\.[a-z]{2,}(?:\.[a-z]{2,})?)\b/i)?.[1];
  if (domain) return normalizeWebsite(domain);
  const named = text.match(
    /\b(youtube|google|github|wikipedia|amazon|instagram|reddit|twitch|spotify|gmail|netflix|twitter|facebook|whatsapp|outlook|bing)\b/i,
  )?.[1];
  if (named) return normalizeWebsite(named);
  if (/\b(?:x|twitter)\b/i.test(text) && /\b(apri|open|vai|go)\b/i.test(text)) return normalizeWebsite('x');
  return null;
}

export function searchQuery(text: string): string | null {
  const match = text.match(
    /^(?:cerca(?:\s+su\s+internet)?|search(?:\s+the\s+web)?(?:\s+for)?|trova(?:\s+su\s+internet)?|look up|google)\s+(.+)$/i,
  );
  return match?.[1]?.trim() || null;
}
