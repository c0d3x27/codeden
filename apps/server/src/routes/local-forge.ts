import {
  LocalChangeRevision,
  LocalCheckRecoveryRequest,
  LocalCheckRun,
  LocalIssueCommentRequest,
  LocalIssueDraft,
  LocalIssuePatch,
  LocalIssueReplacement,
  LocalIssueReplacementRequest,
  LocalMergeCompletion,
  LocalMergeRecoveryRequest,
  LocalReviewRetryRequest,
  LocalReviewRetryResponse,
  LocalVisionCommitRequest,
  LocalVisionStatus,
} from "@codeden/contracts";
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
 * as a body field. Manual completion is available only in the explicitly
 * enabled local factory preview and goes through the serialized controller.
 */
export function projectLocalForgeRoutes(s: AppServices) {
  const owner = { kind: "owner" } as const;
  const forge = s.localForge;
  return new Hono()
    .get("/:id/local-forge", (c) => c.json(forge.snapshot(c.req.param("id"))))
    .get("/:id/local-forge/vision", async (c) =>
      c.json(LocalVisionStatus.parse(await s.factory.localVisionStatus(c.req.param("id")))),
    )
    .post("/:id/local-forge/vision/commit", jsonBody(LocalVisionCommitRequest), async (c) =>
      c.json(
        LocalVisionStatus.parse(
          await s.factory.commitLocalVisionForOwner(c.req.param("id"), c.req.valid("json")),
        ),
      ),
    )
    .post("/:id/local-forge/retry-review", jsonBody(LocalReviewRetryRequest), async (c) => {
      const request = c.req.valid("json");
      if (request.revision.ref.projectId !== c.req.param("id")) {
        throw badRequest("Local change belongs to another project");
      }
      return c.json(
        LocalReviewRetryResponse.parse(await s.factory.retryLocalReviewForOwner(request)),
      );
    })
    .post("/:id/local-forge/merge", jsonBody(LocalChangeRevision), async (c) => {
      const revision = c.req.valid("json");
      if (revision.ref.projectId !== c.req.param("id")) {
        throw badRequest("Local change belongs to another project");
      }
      const result = await s.factory.completeLocalChangeForOwner(revision);
      return c.json(LocalMergeCompletion.parse(result));
    })
    .post("/:id/local-forge/reconcile-merge", jsonBody(LocalMergeRecoveryRequest), async (c) =>
      c.json(
        LocalMergeCompletion.parse(
          await s.factory.reconcileLocalMergeForOwner(c.req.param("id"), c.req.valid("json")),
        ),
      ),
    )
    .post("/:id/local-forge/recover-check", jsonBody(LocalCheckRecoveryRequest), async (c) =>
      c.json(
        LocalCheckRun.parse(
          await s.factory.recoverLocalCheckForOwner(c.req.param("id"), c.req.valid("json")),
        ),
      ),
    )
    .post("/:id/local-forge/issues", jsonBody(LocalIssueDraft), (c) =>
      c.json(forge.issues.create(c.req.param("id"), c.req.valid("json"), owner), 201),
    )
    .post(
      "/:id/local-forge/issues/:number/replace",
      jsonBody(LocalIssueReplacementRequest),
      async (c) => {
        const ref = issueRef(c.req.param("id"), c.req.param("number"));
        return c.json(
          LocalIssueReplacement.parse(
            await s.factory.replaceLocalIssueForOwner(ref, c.req.valid("json")),
          ),
        );
      },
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
