import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDirectory, listDirectories } from "../src/services/files/fs-browser";
import { removeTree } from "./support/remove-tree";

let root: string;
let dataHome: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "codeden-mkdir-")));
  dataHome = join(root, "data");
  mkdirSync(dataHome);
});

afterEach(async () => {
  await removeTree(root);
});

describe("createDirectory", () => {
  it("creates and lists a new empty directory", () => {
    const path = join(root, "My App");
    expect(createDirectory({ parent: root, name: "My App" }, dataHome)).toEqual({ path });
    expect(listDirectories(root).entries).toContainEqual({
      path,
      name: "My App",
      hidden: false,
      isGitRepo: false,
    });
  });

  it("refuses existing folders and files without changing them", () => {
    mkdirSync(join(root, "folder"));
    const file = join(root, "file");
    writeFileSync(file, "keep");
    for (const name of ["folder", "file"]) {
      expect(() => createDirectory({ parent: root, name }, dataHome)).toThrow(
        "That name is already in use",
      );
    }
    expect(readFileSync(file, "utf8")).toBe("keep");
  });

  it("refuses invalid parents and names without creating intermediate folders", () => {
    expect(() => createDirectory({ parent: "relative", name: "test" }, dataHome)).toThrow();
    expect(() => createDirectory({ parent: root, name: "../escape" }, dataHome)).toThrow();
    const missing = join(root, "missing");
    expect(() => createDirectory({ parent: missing, name: "test" }, dataHome)).toThrow();
    expect(existsSync(missing)).toBe(false);
  });

  it("protects CodeDen's data and Git metadata", () => {
    expect(() => createDirectory({ parent: dataHome, name: "test" }, dataHome)).toThrow();
    const git = join(root, ".git");
    mkdirSync(git);
    expect(() => createDirectory({ parent: git, name: "test" }, dataHome)).toThrow();
    expect(existsSync(join(dataHome, "test"))).toBe(false);
    expect(existsSync(join(git, "test"))).toBe(false);
  });
});
