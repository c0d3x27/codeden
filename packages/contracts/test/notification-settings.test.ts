import { describe, expect, it } from "vitest";
import { Settings } from "../src";

/** Parse, serialize to JSON and parse again; the result must be stable. */
function roundTrip(value: unknown): Settings {
  const first = Settings.parse(value);
  const second = Settings.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

describe("notification settings", () => {
  it("turns the attention chime on by default", () => {
    expect(Settings.parse({}).notifications.sound).toBe(true);
  });

  it("reads settings files saved before the sound switch and categories existed", () => {
    const s = roundTrip({ notifications: { toasts: false, browser: true } });
    expect(s.notifications).toEqual({
      toasts: false,
      browser: true,
      sound: true,
      categories: { needs_you: true, failure: true, factory: false, automation: true },
      phone: {
        enabled: false,
        service: "ntfy",
        server: null,
        topic: null,
        gotifyServer: null,
        openUrl: null,
        events: { approval: true, question: true, pr_review: true, run_failed: true },
      },
    });
  });

  it("keeps ntfy settings saved before Gotify was offered working unchanged", () => {
    const phone = {
      enabled: true,
      server: "https://ntfy.example.com",
      topic: "codeden-abc_123",
      openUrl: null,
      events: { approval: true, question: false, pr_review: true, run_failed: true },
    };
    expect(roundTrip({ notifications: { phone } }).notifications.phone).toEqual({
      ...phone,
      service: "ntfy",
      gotifyServer: null,
    });
  });

  it("round-trips phone notifications and refuses addresses and topics that aren't plain", () => {
    const phone = {
      enabled: true,
      service: "gotify",
      gotifyServer: "https://push.example.com",
      server: "http://192.168.1.5:8080/",
      topic: "codeden-abc_123",
      openUrl: "https://box.example.ts.net:8445",
      events: { question: false },
    };
    expect(roundTrip({ notifications: { phone } }).notifications.phone).toEqual({
      ...phone,
      server: "http://192.168.1.5:8080",
      events: { approval: true, question: false, pr_review: true, run_failed: true },
    });
    for (const bad of [
      { server: "file:///etc/passwd" },
      { server: "https://user:pass@ntfy.example.com" },
      { server: "https://ntfy.example.com/my-topic" },
      { server: "https://ntfy.sh" },
      { server: "http://NTFY.sh.:80" },
      { gotifyServer: "https://push.example.com/message?token=x" },
      { gotifyServer: "ftp://push.example.com" },
      { openUrl: "javascript:alert(1)" },
      { topic: "../v1/account" },
      { topic: "a\r\nX-Evil: 1" },
      { topic: "" },
    ]) {
      expect(Settings.safeParse({ notifications: { phone: bad } }).success).toBe(false);
    }
  });

  it("keeps factory activity quiet by default and round-trips a category switch", () => {
    expect(Settings.parse({}).notifications.categories.factory).toBe(false);
    const s = roundTrip({ notifications: { categories: { factory: true, automation: false } } });
    expect(s.notifications.categories).toEqual({
      needs_you: true,
      failure: true,
      factory: true,
      automation: false,
    });
  });

  it("round-trips the sound switch when turned off", () => {
    const s = roundTrip({ notifications: { sound: false } });
    expect(s.notifications.sound).toBe(false);
    expect(s.notifications.toasts).toBe(true);
  });

  it("rejects a non-boolean sound value", () => {
    expect(Settings.safeParse({ notifications: { sound: "loud" } }).success).toBe(false);
  });
});
