import { describe, expect, it } from "vitest";
import { SystemUsage } from "../src";

const roundTrip = (value: SystemUsage) =>
  expect(SystemUsage.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

describe("SystemUsage", () => {
  it("round-trips a sample with a graphics card and without", () => {
    roundTrip({
      sampledAt: "2026-12-09T08:00:00.000Z",
      cpu: { percent: 37.5, cores: 16 },
      memory: { usedBytes: 12_884_901_888, totalBytes: 34_359_738_368 },
      gpus: [
        {
          name: "NVIDIA GeForce RTX 4090",
          percent: 12,
          memoryUsedBytes: 2_147_483_648,
          memoryTotalBytes: 25_769_803_776,
        },
      ],
    });
    roundTrip({
      sampledAt: "2026-12-09T08:00:05.000Z",
      cpu: { percent: null, cores: 4 },
      memory: { usedBytes: 0, totalBytes: 8_589_934_592 },
      gpus: [],
    });
  });

  it("refuses a load above 100%", () => {
    expect(() =>
      SystemUsage.parse({
        sampledAt: "2026-12-09T08:00:00.000Z",
        cpu: { percent: 140, cores: 4 },
        memory: { usedBytes: 1, totalBytes: 2 },
        gpus: [],
      }),
    ).toThrow();
  });
});
