import { describe, expect, it } from "vitest";
import { ProjectAdmission } from "../src/services/sessions/project-admission";

describe("native project merge admission", () => {
  it("fences planning and starts only in the locked project, then releases on error", async () => {
    const gate = new ProjectAdmission();
    await expect(
      gate.exclusive("one", async () => {
        expect(() => gate.assertOpen("one")).toThrow("local merge");
        await expect(gate.shared("one", async () => 1)).rejects.toThrow("local merge");
        await expect(gate.exclusive("one", async () => 1)).rejects.toThrow("local merge");
        expect(await gate.shared("two", async () => 2)).toBe(2);
        throw new Error("failed");
      }),
    ).rejects.toThrow("failed");
    expect(() => gate.assertOpen("one")).not.toThrow();
  });

  it("does not enter an exclusive merge while a session is being prepared", async () => {
    const gate = new ProjectAdmission();
    await gate.shared("one", async () => {
      await gate.shared("one", async () => {
        await expect(gate.exclusive("one", async () => 1)).rejects.toThrow("being prepared");
      });
      await expect(gate.exclusive("one", async () => 1)).rejects.toThrow("being prepared");
    });
    expect(await gate.exclusive("one", async () => 1)).toBe(1);
  });
});
