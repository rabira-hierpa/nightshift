import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../../site/index.html", import.meta.url), "utf8");
const cname = readFileSync(new URL("../../../site/CNAME", import.meta.url), "utf8");
const siteLogo = readFileSync(new URL("../../../site/logo.svg", import.meta.url), "utf8");
const docsLogo = readFileSync(new URL("../../../docs/logo.svg", import.meta.url), "utf8");
const workflow = readFileSync(new URL("../../../.github/workflows/pages.yml", import.meta.url), "utf8");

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
    const steps = ["Notion task", "Plan", "Code", "Review", "Draft PR", "You merge"];
    let prev = -1;
    for (const step of steps) {
      const at = how.indexOf(step);
      expect(at, `missing step ${step}`).toBeGreaterThan(prev);
      prev = at;
    }

    expect(html).toContain('href="https://github.com/rabira-hierpa/nightshift"');
    expect(html).toContain('id="skill-listing"');
    expect(html).toMatch(/rel="icon"[^>]*href="logo\.svg"|href="logo\.svg"[^>]*rel="icon"/);
  });

  it("loads only its own scripts and no third-party resources", () => {
    // Motion libraries are vendored into site/vendor (no CDN, no tracking); inline scripts are not allowed.
    const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    for (const tag of scripts) {
      const src = tag.match(/\bsrc="([^"]+)"/i)?.[1];
      expect(src, `inline or remote script: ${tag}`).toMatch(/^(vendor\/)?[\w.-]+\.js$/);
    }
    expect(html).not.toMatch(/<script\b[^>]*>(?!\s*<\/script>)/i);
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
});
