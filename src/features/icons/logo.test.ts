import { describe, expect, it } from "vitest";
import { pickLogo } from "./logo.js";

describe("pickLogo", () => {
  it("prefers a logo over icons and favicons, raster over SVG, shallow over deep", () => {
    expect(pickLogo(["web/src/app/favicon.ico", "web/src/app/icon.svg", "web/public/logo.svg", "web/public/logo.png"])).toBe("web/public/logo.png");
    expect(pickLogo(["public/Favicon.png", "public/logoring.jpeg"])).toBe("public/logoring.jpeg");
    expect(pickLogo(["build/icon-mac.png", "build/icon-512.png", "src/assets/foo.png"])).toBe("build/icon-512.png");
  });

  it("skips platform icon sets, dependencies and tests", () => {
    expect(pickLogo(["ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-1024x1024@1x.png", "node_modules/x/logo.png", "tests/fixtures/logo.png"])).toBeUndefined();
  });
});
