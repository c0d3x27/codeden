import { describe, expect, it } from "vitest";
import { ProjectBranchesResponse, UpdateProjectRequest } from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

describe("a project's default branch", () => {
  it("round-trips the branches response", () => {
    const body = {
      defaultBranch: "trunk",
      branches: [
        { name: "feature/next", local: false, remote: true },
        { name: "trunk", local: true, remote: true },
      ],
    };
    expect(roundTrip(ProjectBranchesResponse, body)).toEqual(body);
    expect(roundTrip(ProjectBranchesResponse, { defaultBranch: null, branches: [] })).toEqual({
      defaultBranch: null,
      branches: [],
    });
  });

  it("trims a new default branch and refuses an empty one", () => {
    expect(UpdateProjectRequest.parse({ defaultBranch: " main " })).toEqual({
      defaultBranch: "main",
    });
    expect(UpdateProjectRequest.parse({ defaultBranch: null })).toEqual({ defaultBranch: null });
    expect(UpdateProjectRequest.safeParse({ defaultBranch: "  " }).success).toBe(false);
  });
});
