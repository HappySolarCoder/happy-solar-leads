import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BLOOM_URL, openBloom, resolveBloomUrl } from "../../app/utils/bloom";

const root = path.join(import.meta.dirname, "../..");

test("Open Bloom defaults to bloom.happyslr.com and only accepts https", () => {
  assert.equal(resolveBloomUrl(undefined), "https://bloom.happyslr.com");
  assert.equal(resolveBloomUrl(""), "https://bloom.happyslr.com");
  assert.equal(resolveBloomUrl("   "), "https://bloom.happyslr.com");
  assert.equal(resolveBloomUrl("https://bloom-preview.example.test/app"), "https://bloom-preview.example.test/app");
  for (const bad of ["http://bloom.example.test", "javascript:alert(1)", "data:text/html,x", "not a url", "https://user:pw@bloom.example.test"]) {
    assert.equal(resolveBloomUrl(bad), "https://bloom.happyslr.com", bad);
  }
  assert.equal(BLOOM_URL, resolveBloomUrl(process.env.NEXT_PUBLIC_BLOOM_URL));
});

test("the More screen offers Open Bloom to every role and does not replace Raydar", () => {
  const page = readFileSync(path.join(root, "app/mobile/more/page.tsx"), "utf8");
  const at = page.indexOf("Open Bloom");
  assert.ok(at > 0);
  assert.ok(page.indexOf("openBloom") < page.indexOf("canAssignLeads"), "the row is not inside the manager-only list");
  assert.match(page, /rm-bloom-row/);
  assert.doesNotMatch(page, /router\.(push|replace)\([^)]*bloom/i);
  assert.match(readFileSync(path.join(root, "package.json"), "utf8"), /"@capacitor\/browser": "\^?8/);
  const swift = readFileSync(path.join(root, "ios/App/CapApp-SPM/Package.swift"), "utf8");
  assert.match(swift, /CapacitorBrowser/);
  const gradle = readFileSync(path.join(root, "android/app/capacitor.build.gradle"), "utf8");
  assert.match(gradle, /capacitor-browser/);
  assert.match(readFileSync(path.join(root, "android/capacitor.settings.gradle"), "utf8"), /capacitor-browser/);
});

test("native opens the in-app browser and web or a missing plugin uses noopener", async () => {
  const windows: string[][] = [];
  const browsers: string[] = [];
  assert.equal(await openBloom({
    isNative: () => false,
    openWindow: (url, target, features) => { windows.push([url, target, features]); },
    openBrowser: async (url) => { browsers.push(url); },
  }), "window");
  assert.deepEqual(windows, [["https://bloom.happyslr.com", "_blank", "noopener,noreferrer"]]);
  assert.equal(browsers.length, 0);

  windows.length = 0;
  assert.equal(await openBloom({
    isNative: () => true,
    openBrowser: async (url) => { browsers.push(url); },
    openWindow: (url, target, features) => { windows.push([url, target, features]); },
  }), "browser");
  assert.deepEqual(browsers, ["https://bloom.happyslr.com"]);
  assert.equal(windows.length, 0);

  assert.equal(await openBloom({
    isNative: () => true,
    openBrowser: async () => { throw new Error("plugin missing"); },
    openWindow: (url, target, features) => { windows.push([url, target, features]); },
  }), "window");
  assert.deepEqual(windows, [["https://bloom.happyslr.com", "_blank", "noopener,noreferrer"]]);
});
