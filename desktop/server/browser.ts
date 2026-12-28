import fs from 'node:fs';
import path from 'node:path';
import type { BrowserState } from '../shared/types';
import type { Bus } from './bus';
import { AleError, errorMessage } from './errors';
import { extractiveSummary } from './uploads';
import { normalizeWebsite } from './urls';

export class BrowserService {
  private state: BrowserState = {
    mode: 'idle',
    url: '',
    title: '',
    text: '',
    userDriving: false,
    running: false,
    detail: 'No page is open.',
    hasScreenshot: false,
  };

  private playwright: null | {
    browser: { close: () => Promise<void> };
    page: {
      goto: (url: string, opts: { timeout: number; waitUntil: string }) => Promise<unknown>;
      title: () => Promise<string>;
      innerText: (selector: string) => Promise<string>;
      click: (selector: string) => Promise<void>;
      fill: (selector: string, value: string) => Promise<void>;
      screenshot: (opts: { type: 'png'; fullPage: boolean }) => Promise<Buffer>;
      url: () => string;
    };
  } = null;

  constructor(
    private readonly dataDir: string,
    private readonly bus: Bus,
    private readonly allowLocal: () => boolean,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    fs.mkdirSync(path.join(dataDir, 'browser'), { recursive: true });
  }

  snapshot(): BrowserState {
    return { ...this.state };
  }

  screenshotPath(): string {
    return path.join(this.dataDir, 'browser', 'latest.png');
  }

  assertAgentMayAct(): void {
    if (this.state.userDriving) {
      throw new AleError('USER_DRIVING', 'You have taken control of the browser. Release it before ALE AI continues.', 409);
    }
  }

  setUserDriving(value: boolean): BrowserState {
    this.state.userDriving = value;
    this.state.detail = value ? 'You are driving the browser.' : this.state.detail;
    this.emit();
    return this.snapshot();
  }

  async open(rawUrl: string): Promise<BrowserState> {
    const url = assertSafeUrl(normalizeWebsite(rawUrl), this.allowLocal());
    this.state.running = true;
    this.state.url = url.toString();
    this.state.detail = 'Opening the page…';
    this.emit();
    const launched = await this.tryPlaywright(url.toString());
    if (!launched) await this.fetchPage(url.toString());
    this.state.running = false;
    this.emit();
    return this.snapshot();
  }

  async click(selector: string): Promise<BrowserState> {
    this.assertAgentMayAct();
    if (!this.playwright) {
      throw new AleError('BROWSER_LIMITED', 'Clicking needs the Chromium browser. Page text is available without it.');
    }
    await this.playwright.page.click(selector);
    await this.refreshPlaywright();
    return this.snapshot();
  }

  async type(selector: string, value: string): Promise<BrowserState> {
    this.assertAgentMayAct();
    if (!this.playwright) {
      throw new AleError('BROWSER_LIMITED', 'Typing into a page needs the Chromium browser.');
    }
    await this.playwright.page.fill(selector, value);
    await this.refreshPlaywright();
    return this.snapshot();
  }

  async extract(): Promise<{ title: string; url: string; text: string; summary: string }> {
    return {
      title: this.state.title,
      url: this.state.url,
      text: this.state.text.slice(0, 20_000),
      summary: extractiveSummary(this.state.text),
    };
  }

  async compare(urls: string[]): Promise<Array<{ url: string; title: string; prices: string[]; excerpt: string }>> {
    const results = [];
    for (const raw of urls.slice(0, 5)) {
      await this.open(raw);
      results.push({
        url: this.state.url,
        title: this.state.title,
        prices: findPrices(this.state.text),
        excerpt: this.state.text.slice(0, 400),
      });
    }
    return results;
  }

  async stop(): Promise<BrowserState> {
    if (this.playwright) {
      try {
        await this.playwright.browser.close();
      } catch {
        // Closing a browser that already exited is fine.
      }
      this.playwright = null;
    }
    this.state = {
      mode: 'idle',
      url: '',
      title: '',
      text: '',
      userDriving: false,
      running: false,
      detail: 'Browser stopped.',
      hasScreenshot: false,
    };
    this.emit();
    return this.snapshot();
  }

  private async tryPlaywright(url: string): Promise<boolean> {
    try {
      const loaded = await importPlaywright();
      if (!loaded) return false;
      if (!this.playwright) {
        const browser = await loaded.chromium.launch({ headless: true });
        const context = await browser.newContext({ viewport: { width: 1100, height: 720 } });
        const page = await context.newPage();
        this.playwright = { browser, page };
      }
      await this.playwright.page.goto(url, { timeout: 15000, waitUntil: 'domcontentloaded' });
      await this.refreshPlaywright();
      this.state.mode = 'playwright';
      this.state.detail = 'Live Chromium session.';
      return true;
    } catch (error) {
      this.state.detail = `Chromium is unavailable (${errorMessage(error)}). Using page fetch instead.`;
      if (this.playwright) {
        try {
          await this.playwright.browser.close();
        } catch {
          // ignore
        }
        this.playwright = null;
      }
      return false;
    }
  }

  private async refreshPlaywright(): Promise<void> {
    if (!this.playwright) return;
    const page = this.playwright.page;
    this.state.title = await page.title();
    this.state.url = page.url();
    this.state.text = (await page.innerText('body')).slice(0, 40_000);
    const shot = await page.screenshot({ type: 'png', fullPage: false });
    fs.writeFileSync(this.screenshotPath(), shot);
    this.state.hasScreenshot = true;
    this.emit();
  }

  private async fetchPage(url: string): Promise<void> {
    const response = await this.fetchImpl(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
      headers: { 'user-agent': 'ALE-AI/0.1', accept: 'text/html,text/plain,application/json' },
    });
    const raw = await response.text();
    this.state.mode = 'http';
    this.state.title = titleFromHtml(raw) || url;
    this.state.text = htmlToText(raw).slice(0, 40_000);
    this.state.hasScreenshot = false;
    this.state.detail = response.ok
      ? 'Page fetched. Install Chromium through Playwright for a live viewport.'
      : `The page returned HTTP ${response.status}.`;
  }

  private emit(): void {
    this.bus.emit({ type: 'browser', state: this.snapshot() });
  }
}

export function assertSafeUrl(raw: string, allowLocal: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AleError('BAD_URL', 'Enter a full http or https URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AleError('BAD_URL', 'Only http and https URLs can be opened.');
  }
  const host = url.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal' || host.endsWith('.internal')) {
    throw new AleError('BAD_URL', 'That address is blocked.');
  }
  const local =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
  if (local && !allowLocal) {
    throw new AleError('BAD_URL', 'Local network addresses are blocked unless local browsing is enabled.');
  }
  return url;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findPrices(text: string): string[] {
  const matches = text.match(/(?:[$€£]\s?\d+(?:[.,]\d{2})?)|(?:\d+(?:[.,]\d{2})?\s?(?:USD|EUR|GBP))/g) ?? [];
  return [...new Set(matches)].slice(0, 12);
}

function titleFromHtml(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? htmlToText(match[1]).slice(0, 160) : '';
}

async function importPlaywright(): Promise<null | {
  chromium: {
    launch: (opts: { headless: boolean }) => Promise<{
      newContext: (opts: { viewport: { width: number; height: number } }) => Promise<{
        newPage: () => Promise<NonNullable<BrowserService['playwright']>['page']>;
      }>;
      close: () => Promise<void>;
    }>;
  };
}> {
  try {
    const name = 'playwright';
    return (await import(name)) as never;
  } catch {
    return null;
  }
}
