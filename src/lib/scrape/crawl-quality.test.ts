import assert from "node:assert/strict";
import test from "node:test";
import { looksBlocked } from "./http.ts";
import { classifyCrawlOutcome, isUsableSource } from "./crawl-quality.ts";

test("looksBlocked covers Vercel checkpoint", () => {
  assert.equal(looksBlocked(200, "Vercel Security Checkpoint"), true);
  assert.equal(looksBlocked(200, "normal page content"), false);
});

test("classify marks blocked and thin sources", () => {
  const blocked = classifyCrawlOutcome({
    statusCode: 200,
    wordCount: 5,
    title: "Just a moment",
    description: "",
    textPreview: "cloudflare",
    markdown: "",
  });
  assert.equal(blocked, "blocked");
  assert.equal(
    isUsableSource({
      url: "https://example.com",
      title: "x",
      description: "",
      markdown: "word ".repeat(50),
      textPreview: "",
      links: [],
      media: [],
      structured: [],
      patterns: [],
      interactive: [],
      mobile: { hasAppLinks: false, isMobileOptimized: false },
      wordCount: 50,
      statusCode: 200,
      contentType: "text/html",
      engines: [],
      fetchedAt: new Date().toISOString(),
      crawlOutcome: "ok",
    }),
    true,
  );
});