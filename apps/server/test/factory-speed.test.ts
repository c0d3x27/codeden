import { ModelInfo } from "@codeden/contracts";
import { expect, it } from "vitest";
import { createFactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

it("routes speed by role and drops a tier no longer offered by the reviewer", async () => {
  const env = createFactoryEnv();
  try {
    const { enable, verifying } = factorySteps(() => env);
    env.models.codex = [
      ModelInfo.parse({
        id: "quick",
        label: "Quick",
        speeds: [{ id: "standard" }, { id: "fast" }],
      }),
    ];
    await enable("software_factory", {
      tuning: {
        builderProvider: "codex",
        builderModel: "quick",
        builderSpeed: "fast",
        reviewerProvider: "codex",
        reviewerModel: "quick",
        reviewerSpeed: "ultrafast",
      },
    });
    await verifying();
    expect(env.starts.map((s) => s.speed)).toEqual(["fast", null]);
  } finally {
    env.close();
  }
});
