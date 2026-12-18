import { type ModelInfo, ReasoningEffort } from "@codeden/contracts";
import { findOption, modelsOf, optionValues } from "../acp/config";
import type { AcpSessionSetup } from "../acp/protocol";
import { DEFAULT_MODEL_ID } from "../util/model";

/**
 * agy exposes thought levels for the selected model. Keep the options already seen for
 * other models, without promising the same levels for an untried model.
 */
export function antigravityModelInfos(
  setup: AcpSessionSetup,
  previous: ModelInfo[] = [],
): ModelInfo[] {
  const reported = modelsOf(setup);
  const option = findOption(setup.configOptions, "thought_level");
  const efforts = option
    ? optionValues(option).flatMap(({ value }) => {
        const level = ReasoningEffort.safeParse(value);
        return level.success ? [level.data] : [];
      })
    : [];
  const models: ModelInfo[] = [
    {
      id: DEFAULT_MODEL_ID,
      label: "Default",
      description: "Use Antigravity CLI's configured model",
      efforts: [],
      isDefault: true,
    },
  ];
  const seen = new Set([DEFAULT_MODEL_ID]);
  for (const m of reported?.models ?? []) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    models.push({
      id: m.id,
      label: m.name || m.id,
      ...(m.description ? { description: m.description } : {}),
      efforts:
        m.id === reported?.current
          ? efforts
          : (previous.find((item) => item.id === m.id)?.efforts ?? []),
    });
  }
  return models;
}
