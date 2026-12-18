import { LocalReviewSubmission } from "@codeden/contracts";
import { defineTool } from "../../define";
import { asTool, forSession } from "./shared";

export const factorySubmitLocalReview = defineTool({
  name: "factory_submit_local_review",
  description:
    "Submit an independent verdict for your exact native local change assignment. Report real findings and test gaps; never approve an unverified revision. No merge is performed by this tool.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  isAvailable: forSession((services, id) => services.factory.canSubmitLocalReview(id)),
  input: LocalReviewSubmission,
  handler: async (input, { services, sessionId }) =>
    asTool(() => services.factory.submitLocalReview(sessionId, input)),
});
