import { useCallback } from "react";
import { toast } from "sonner";
import { useClient } from "./api";

/**
 * Give a project's manager the user's description of the application, so it prepares the vision,
 * checks and activation request. Resolves to whether it was sent; a failure keeps the project.
 */
export function useDescribeApplication() {
  const client = useClient();
  return useCallback(
    async (projectId: string, description: string): Promise<boolean> => {
      try {
        await client.orchestration.send("pm", projectId, {
          text: `Prepare this project for the factory. This is the application I want:\n\n${description}`,
          attachments: [],
        });
        return true;
      } catch (error) {
        toast.error("Couldn't reach the project manager", {
          description: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    [client],
  );
}
