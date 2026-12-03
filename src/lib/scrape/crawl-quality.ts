import { looksBlocked } from "./http.ts";
import type { CrawlOutcome, SourceResult } from "./types.ts";

/** Shared challenge / empty-JS heuristics for crawled pages and raw HTML. */
export function isChallengeText(text: string): boolean {
  const sample = text.slice(0, 8_000).toLowerCase();
  if (!sample.trim()) return true;
  if (looksBlocked(200, sample)) return true;
  return (
    /vercel security checkpoint|security checkpoint|otwierasz stron[eę]|sprawdzamy, czy to nie robot|enable javascript and cookies|ray id:|_incapsula_resource|please wait while your request is being verified/i.test(
      sample,
    ) || /^just a moment/i.test(sample.trim())
  );
}

export function isThinJsShell(wordCount: number, text: string, statusCode: number): boolean {
  if (statusCode >= 400) return false;
  if (wordCount >= 80) return false;
  const visible = text.replace(/\s+/g, " ").trim();
  if (visible.length < 120) return true;
  return wordCount < 15 && /<(script|noscript)\b/i.test(text);
}

export function classifyCrawlOutcome(source: Pick<SourceResult, "statusCode" | "wordCount" | "title" | "description" | "textPreview" | "markdown">): CrawlOutcome {
  const probe = [source.title, source.description, source.textPreview, source.markdown.slice(0, 2_000)].join("\n");
  if (source.statusCode === 0) return "error";
  if (source.statusCode >= 400 || isChallengeText(probe)) return "blocked";
  if (isThinJsShell(source.wordCount, probe, source.statusCode)) return "thin";
  if (source.wordCount < 40) return "thin";
  return "ok";
}

export function isUsableSource(source: SourceResult): boolean {
  const outcome = source.crawlOutcome ?? classifyCrawlOutcome(source);
  return outcome === "ok";
}