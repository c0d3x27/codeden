import type { GithubService } from "../github/github-service";
import { PR_BATCH_SIZE } from "../github/graphql";

/** Most watched commits in a repository without CI have no rollup at all.
 * Only a confirmed null on the exact SHA avoids the two REST requests.
 * A real rollup, unreadable field, missing commit or error keeps the full
 * check-run and status inspection, including the normal regression rules. */
export async function emptyRollups(github: GithubService, projectId: string, shas: string[]) {
  const { owner, repo } = github.githubRepo(projectId);
  const empty = new Set<string>();
  for (let start = 0; start < shas.length; start += PR_BATCH_SIZE) {
    const batch = shas.slice(start, start + PR_BATCH_SIZE);
    const variables: Record<string, string> = { owner, repo };
    const inputs = batch.map((sha, i) => {
      variables[`sha${i}`] = sha;
      return `$sha${i}: GitObjectID!`;
    });
    const fields = batch.map(
      (_, i) =>
        `c${i}: object(oid: $sha${i}) { ... on Commit { oid statusCheckRollup { state } } }`,
    );
    const query = `query($owner: String!, $repo: String!, ${inputs.join(", ")}) {
      repository(owner: $owner, name: $repo) { ${fields.join("\n")} }
    }`;
    const data = await github.client.graphql<{
      repository: Record<string, { oid: string; statusCheckRollup: unknown } | null> | null;
    }>(query, variables);
    for (const [i, sha] of batch.entries()) {
      const commit = data.repository?.[`c${i}`];
      if (commit?.oid === sha && commit.statusCheckRollup === null) empty.add(sha);
    }
  }
  return empty;
}
