import { describe, expect, it } from "vitest";
import { cleanCodeFiles } from "../src/common/code-bundle.js";
import { parseRepo } from "../src/git/git.service.js";

describe("cleanCodeFiles", () => {
  it("keeps normal files and drops unsafe paths, real .env files and secrets", () => {
    const { files, skipped } = cleanCodeFiles([
      { path: "src/app.ts", content: "export {}" },
      { path: "./README.md", content: "# x" },
      { path: "../evil.sh", content: "x" },
      { path: "/etc/passwd", content: "x" },
      { path: ".git/config", content: "x" },
      { path: ".env", content: "A=1" },
      { path: ".env.example", content: "A=changeme" },
      { path: "keys/id.txt", content: "-----BEGIN RSA PRIVATE KEY-----" },
      { path: "a b/c.ts", content: "ok" },
    ]);
    expect(files.map((f) => f.path).sort()).toEqual([".env.example", "README.md", "a b/c.ts", "src/app.ts", "etc/passwd"].sort());
    expect(skipped.length).toBe(4);
  });
  it("lets the last copy of a path win", () => {
    expect(cleanCodeFiles([{ path: "a.ts", content: "1" }, { path: "a.ts", content: "2" }]).files).toEqual([{ path: "a.ts", content: "2" }]);
  });
});

describe("parseRepo", () => {
  it("reads GitHub and GitLab links and rejects tokens in the link", () => {
    expect(parseRepo("https://github.com/idealake/krama.git")).toMatchObject({ provider: "GITHUB", name: "idealake/krama" });
    expect(parseRepo("https://gitlab.com/g/sub/p")).toMatchObject({ provider: "GITLAB", name: "g/sub/p" });
    expect(parseRepo("https://git.example.com/x/y").provider).toBe("OTHER");
    expect(() => parseRepo("https://user:tok@github.com/a/b")).toThrow();
    expect(() => parseRepo("http://github.com/a/b")).toThrow();
  });
});
