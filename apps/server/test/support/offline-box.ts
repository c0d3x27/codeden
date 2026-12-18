import { afterEach, expect, vi } from "vitest";

// These suites exercise local routing and ownership with dummy credentials.
// Never load the real SDK, even when a backend error is caught internally.
const unexpected = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("Unmocked Box operation");
  }),
);
vi.mock("@upstash/box", () => ({
  Box: { list: unexpected, get: unexpected, create: unexpected },
  BoxError: class extends Error {},
}));
afterEach(() => {
  expect(unexpected).not.toHaveBeenCalled();
  unexpected.mockClear();
});
