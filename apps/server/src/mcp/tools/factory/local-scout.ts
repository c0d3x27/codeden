import { LocalScoutReport } from "@codeden/contracts";
import { defineTool } from "../../define";
import { asTool, forSession } from "./shared";

export const factoryReportLocalScout = defineTool({
  name: "factory_report_local_scout",
  description:
    "Report one native local discovery round with exact committed source excerpts and testable acceptance criteria. The server verifies the assigned checkout and evidence before filing. An empty list is valid.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  isAvailable: forSession((services, id) => services.factory.canReportLocalScout(id)),
  input: LocalScoutReport,
  handler: async (input, { services, sessionId }) =>
    asTool(() => services.factory.reportLocalScout(sessionId, input)),
});
