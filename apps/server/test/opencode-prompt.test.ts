import { describe, expect, it } from "vitest";
import { agentPrompt, codedenSystemPrompt, type PromptSession } from "../src/mcp/prompt";
import { allTools } from "../src/mcp/tools";
import { rolePrompt } from "../src/services/orchestration/prompts";

const base: PromptSession = {
  role: "agent",
  startedBy: { kind: "user" },
  worktreePath: "/tmp/code",
  autonomy: "auto",
};

describe("OpenCode role prompts", () => {
  it("uses the registered names for every role and leaves other providers unchanged", () => {
    const names = new Set(allTools.map((tool) => tool.name));
    for (const role of ["agent", "pm", "orchestrator"] as const) {
      for (const project of [{ kind: "local" }, { kind: "github" }] as const) {
        const session = { ...base, role, provider: "opencode" as const };
        const before = role === "agent" ? agentPrompt(session, project) : rolePrompt(role);
        const prompt = codedenSystemPrompt(session, project);
        for (const match of before.matchAll(/`([a-z][a-z_]*)`/g)) {
          const name = match[1];
          if (name && names.has(name)) {
            expect(prompt).not.toContain(`\`${name}\``);
            expect(prompt).toContain(`\`codeden_${name}\``);
          }
        }
        expect(codedenSystemPrompt({ ...session, provider: "claude" }, project)).toBe(before);
      }
    }
  });

  it("names the project-manager tools involved in the reported failure", () => {
    const prompt = codedenSystemPrompt({ ...base, role: "pm", provider: "opencode" }, null);
    for (const tool of ["read_project_notes", "list_automations", "start_session"]) {
      expect(prompt).toContain(`\`codeden_${tool}\``);
    }
  });
});
