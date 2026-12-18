import { LocalIssueCommentRequest, LocalIssueDraft, LocalIssuePatch } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { badRequest } from "../services/errors";
import { jsonBody } from "./validate";

function issueRef(projectId: string, value: string) {
  const number = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(number)) {
    throw badRequest("Invalid local issue number");
  }
  return { backend: "local" as const, projectId, number };
}

/**
 * Authenticated owner routes under /api/projects. The path supplies the project
 * identity and the server supplies the actor. No session token can be supplied
 * as a body field.
 */
export function projectLocalForgeRoutes(s: AppServices) {
  const owner = { kind: "owner" } as const;
  const forge = s.localForge;
  return new Hono()
    .get("/:id/local-forge", (c) => c.json(forge.snapshot(c.req.param("id"))))
    .post("/:id/local-forge/issues", jsonBody(LocalIssueDraft), (c) =>
      c.json(forge.issues.create(c.req.param("id"), c.req.valid("json"), owner), 201),
    )
    .patch("/:id/local-forge/issues/:number", jsonBody(LocalIssuePatch), (c) => {
      const ref = issueRef(c.req.param("id"), c.req.param("number"));
      return c.json(forge.issues.update(ref, c.req.valid("json"), owner));
    })
    .get("/:id/local-forge/issues/:number/comments", (c) => {
      const ref = issueRef(c.req.param("id"), c.req.param("number"));
      return c.json(forge.issues.comments(ref));
    })
    .post("/:id/local-forge/issues/:number/comments", jsonBody(LocalIssueCommentRequest), (c) => {
      const ref = issueRef(c.req.param("id"), c.req.param("number"));
      return c.json(forge.issues.comment(ref, c.req.valid("json").body, owner), 201);
    });
}
