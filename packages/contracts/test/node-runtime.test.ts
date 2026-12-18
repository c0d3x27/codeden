import { describe, expect, it } from "vitest";
import { MIN_NODE_VERSION, meetsMinNodeVersion, parseNodeVersion } from "../src/node-runtime";

describe("the minimum Node.js version", () => {
  it("is 24.5.0, the first 24.x on OpenSSL 3.5", () => {
    expect(MIN_NODE_VERSION).toBe("24.5.0");
  });

  it("reads versions with or without the v and with a suffix", () => {
    expect(parseNodeVersion("v24.22.1")).toEqual([24, 22, 1]);
    expect(parseNodeVersion("24.5.0-pre")).toEqual([24, 5, 0]);
    expect(parseNodeVersion("24")).toBeUndefined();
    expect(parseNodeVersion("")).toBeUndefined();
  });

  it("accepts the minimum and anything newer", () => {
    for (const v of ["24.5.0", "v24.5.0", "24.5.1", "24.10.0", "24.22.3", "26.0.0", "v100.0.0"]) {
      expect(meetsMinNodeVersion(v), v).toBe(true);
    }
  });

  it("refuses older versions and unreadable ones", () => {
    for (const v of ["24.4.9", "v24.0.0", "23.11.0", "22.20.0", "18.20.4", "24", "", "lts"]) {
      expect(meetsMinNodeVersion(v), v).toBe(false);
    }
  });
});
