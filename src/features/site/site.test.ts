import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../../site/index.html", import.meta.url), "utf8");
const cname = readFileSync(new URL("../../../site/CNAME", import.meta.url), "utf8");
const siteLogo = readFileSync(new URL("../../../site/logo.svg", import.meta.url), "utf8");
const docsLogo = readFileSync(new URL("../../../docs/logo.svg", import.meta.url), "utf8");
const workflow = readFileSync(new URL("../../../.github/workflows/pages.yml", import.meta.url), "utf8");
const robots = readFileSync(new URL("../../../site/robots.txt", import.meta.url), "utf8");
const sitemap = readFileSync(new URL("../../../site/sitemap.xml", import.meta.url), "utf8");
const ogImage = readFileSync(new URL("../../../site/og-image.png", import.meta.url));

describe("product site", () => {
  it("has the one-liner, every section and the links", () => {
    expect(html).toContain('lang="en"');
    expect(html).toMatch(/name="viewport"/);
    expect(html).toContain("<h1");
    expect(html).toContain('id="how"');
    expect(html).toContain('id="agents"');
    expect(html).toContain('id="safety"');
    expect(html).toContain('id="install"');
    expect(html).toMatch(/Claude Code/i);
    expect(html).toMatch(/Cursor/i);
    expect(html).toMatch(/local model/i);

    const howStart = html.indexOf('id="how"');
    const howEnd = html.indexOf('id="agents"');
    expect(howStart).toBeGreaterThan(-1);
    expect(howEnd).toBeGreaterThan(howStart);
    const how = html.slice(howStart, howEnd);
    const steps = ["Task", "Plan", "Code", "Review", "Draft PR", "You merge"];
    let prev = -1;
    for (const step of steps) {
      const at = how.indexOf(step);
      expect(at, `missing step ${step}`).toBeGreaterThan(prev);
      prev = at;
    }

    expect(html).toMatch(/Codex/);
    expect(html).toContain('href="https://github.com/rabira-hierpa/nightshift"');
    expect(html).toContain('id="skill-listing"');
    expect(html).toMatch(/rel="icon"[^>]*href="logo\.svg"|href="logo\.svg"[^>]*rel="icon"/);
  });

  it("claims match the README", () => {
    expect(html).not.toContain("tasks in Notion");
    expect(html).not.toContain("your Notion board");
    expect(html).toMatch(/Linux \(beta\)/);
    expect(html).toMatch(/Windows: beta, not tested in CI/);

    const agentsStart = html.indexOf('id="agents"');
    const afterAgents = html.indexOf("<section", agentsStart + 1);
    expect(agentsStart).toBeGreaterThan(-1);
    expect(afterAgents).toBeGreaterThan(agentsStart);
    expect(html.slice(agentsStart, afterAgents)).toContain("Codex");

    const cmds = [...html.matchAll(/class="install-cmd"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(cmds.length).toBeGreaterThan(0);
    expect(new Set(cmds).size).toBe(1);
    expect(cmds[0]).toContain("--source markdown");
  });

  it("loads only its own scripts and no third-party resources", () => {
    // Motion libraries are vendored into site/vendor (no CDN, no tracking); inline scripts are not allowed.
    // JSON-LD structured data is allowed; executable inline/remote scripts are not.
    const scripts = [...html.matchAll(/<script\b[^>]*>/gi)]
      .map((m) => m[0])
      .filter((tag) => !/type="application\/ld\+json"/i.test(tag));
    for (const tag of scripts) {
      const src = tag.match(/\bsrc="([^"]+)"/i)?.[1];
      expect(src, `inline or remote script: ${tag}`).toMatch(/^(vendor\/)?[\w.-]+\.js$/);
    }
    const htmlNoLd = html.replace(
      /<script\b[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi,
      "",
    );
    expect(htmlNoLd).not.toMatch(/<script\b[^>]*>(?!\s*<\/script>)/i);
    expect(html).not.toMatch(/<iframe/i);
    expect(html.toLowerCase()).not.toContain("googletagmanager");
    expect(html.toLowerCase()).not.toContain("analytics");
    expect(html.toLowerCase()).not.toContain("plausible");

    const linkHrefs = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
    for (const tag of linkHrefs) {
      const href = tag.match(/\bhref="([^"]+)"/i)?.[1];
      if (href?.startsWith("http")) {
        expect(href).toBe("https://nightshift.rzcodes.com/");
      }
    }
  });

  it("every image has alt text and dimensions", () => {
    const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) {
      expect(img).toMatch(/\balt=/);
      expect(img).toMatch(/\bwidth=/);
      expect(img).toMatch(/\bheight=/);
    }
  });

  it("declares its dark color scheme", () => {
    expect(html).toMatch(/name="color-scheme" content="dark"/);
  });

  it("uses the project logo", () => {
    expect(siteLogo).toBe(docsLogo);
  });

  it("CNAME points at the custom domain", () => {
    expect(cname.trim()).toBe("nightshift.rzcodes.com");
  });

  it("workflow deploys site/ to Pages", () => {
    expect(workflow).toContain("actions/deploy-pages");
    expect(workflow).toContain("actions/upload-pages-artifact");
    expect(workflow).toContain("path: site");
    expect(workflow).toContain("pages: write");
    expect(workflow).toContain("id-token: write");
    expect(workflow).toContain("branches: [main]");
  });

  it("has complete SEO and social sharing metadata", () => {
    const meta = (attr: "name" | "property", key: string) =>
      html.match(new RegExp(`<meta\\s+${attr}="${key.replace(/[.:]/g, "\\$&")}"\\s+content="([^"]*)"`))?.[1];

    const title = html.match(/<title>([^<]*)<\/title>/)?.[1];
    const description = meta("name", "description");
    expect(title).toBeTruthy();
    expect(description).toBeTruthy();
    expect(description!.length).toBeGreaterThanOrEqual(50);
    expect(description!.length).toBeLessThanOrEqual(160);

    expect(meta("name", "robots")).toContain("index, follow");

    const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/)?.[1];
    expect(canonical).toBe("https://nightshift.rzcodes.com/");

    expect(meta("property", "og:title")).toBeTruthy();
    expect(meta("property", "og:description")).toBeTruthy();
    expect(meta("property", "og:type")).toBe("website");
    expect(meta("property", "og:url")).toBe(canonical);
    expect(meta("property", "og:site_name")).toBeTruthy();
    expect(meta("property", "og:locale")).toBeTruthy();
    const ogImageUrl = meta("property", "og:image");
    expect(ogImageUrl).toBeTruthy();
    expect(ogImageUrl).toMatch(/^https:\/\/nightshift\.rzcodes\.com\/.+\.png$/);
    expect(meta("property", "og:image:width")).toBe("1200");
    expect(meta("property", "og:image:height")).toBe("630");
    expect(meta("property", "og:image:alt")).toBeTruthy();

    expect(meta("name", "twitter:card")).toBe("summary_large_image");
    expect(meta("name", "twitter:title")).toBeTruthy();
    expect(meta("name", "twitter:description")).toBeTruthy();
    const twitterImage = meta("name", "twitter:image");
    expect(twitterImage).toBeTruthy();
    expect(twitterImage).toBe(ogImageUrl);
    expect(meta("name", "twitter:image:alt")).toBeTruthy();
  });

  it("ships the social share image at 1200x630", () => {
    expect(ogImage.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(ogImage.readUInt32BE(16)).toBe(1200);
    expect(ogImage.readUInt32BE(20)).toBe(630);
    expect(ogImage.length).toBeLessThan(1_000_000);

    const ogImageUrl = html.match(/property="og:image"\s+content="([^"]+)"/)?.[1];
    expect(ogImageUrl?.split("/").pop()).toBe("og-image.png");
  });

  it("has valid JSON-LD structured data", () => {
    const block = html.match(
      /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i,
    )?.[1];
    expect(block).toBeTruthy();
    const data = JSON.parse(block!);
    expect(data["@context"]).toBe("https://schema.org");
    const graph = data["@graph"] as Array<Record<string, unknown>>;
    expect(graph.some((item) => item["@type"] === "WebSite")).toBe(true);
    const app = graph.find((item) => item["@type"] === "SoftwareApplication");
    expect(app).toBeTruthy();
    expect(app!.url).toBe("https://nightshift.rzcodes.com/");
    expect(app!.name).toBe("nightshift");
  });

  it("has robots.txt and a sitemap", () => {
    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Sitemap: https://nightshift.rzcodes.com/sitemap.xml");
    expect(sitemap).toContain("<loc>https://nightshift.rzcodes.com/</loc>");
    expect(sitemap).toContain("http://www.sitemaps.org/schemas/sitemap/0.9");
  });
});
