import { expect, it } from "vitest";
import { Checkout } from "../src/services/preview/checkout";
import { localUrl } from "../src/services/preview/process";

it.each(["dirty", "diverged", "other branch", "other upstream", "clean"])(
  "only fast-forwards a clean local tracking branch (%s)",
  async (mode) => {
    const commands: string[][] = [];
    const ref = "refs/remotes/origin/trunk";
    const checkout = new Checkout("home", async (_cmd, args) => {
      const [op, ...rest] = args.slice(4);
      commands.push(args.slice(4));
      const stdout =
        op === "symbolic-ref"
          ? mode === "other branch"
            ? "refs/heads/dev"
            : "refs/heads/trunk"
          : op === "rev-parse" && rest.includes("@{upstream}")
            ? mode === "other upstream"
              ? "refs/remotes/other/trunk"
              : ref
            : op === "status" && mode === "dirty"
              ? " M local.txt"
              : "";
      return {
        stdout,
        stderr: "",
        code: op === "merge-base" && mode === "diverged" ? 1 : 0,
        timedOut: false,
        notFound: false,
        path: null,
      };
    });
    const result = await checkout.syncOriginal({
      cwd: "work",
      root: "preview",
      sha: "new",
      branch: "trunk",
      ref,
    });
    const merges = commands.filter((args) => args[0] === "merge");
    expect(result === null).toBe(mode === "clean");
    expect(merges).toEqual(
      mode === "clean"
        ? [["merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "new"]]
        : [],
    );
  },
);

it("only offers a loopback address from server output", () => {
  expect(localUrl("https://localhost:3000@bad.example/ http://other:5000/")).toBeNull();
  expect(localUrl("http://0.0.0.0:5200/secret?key=private")).toBe("http://127.0.0.1:5200/");
});
