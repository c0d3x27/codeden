import { describe, expect, it } from "vitest";
import { splitTextToolCalls, textCallItem } from "../src/util/text-tool-calls";

// The shape a local model's reply took when its server didn't parse the call (a session's
// `finish` written as text, with a JSON-array parameter).
const finishAsText = [
  "<tool_call>",
  "<function=finish>",
  "<parameter=outcome>",
  "success",
  "</parameter>",
  "<parameter=summary>",
  "Two findings.",
  "Both in frontend.",
  "</parameter>",
  "<parameter=nextSteps>",
  '["Bump axios", "Rerun the audit"]',
  "</parameter>",
  "</function>",
  "</tool_call>",
].join("\n");

describe("splitTextToolCalls", () => {
  it("parses the function/parameter form, JSON parameters included", () => {
    const { prose, calls } = splitTextToolCalls(finishAsText);
    expect(prose).toBe("");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      name: "finish",
      input: {
        outcome: "success",
        summary: "Two findings.\nBoth in frontend.",
        nextSteps: ["Bump axios", "Rerun the audit"],
      },
    });
  });

  it("parses the JSON form and keeps the prose around it", () => {
    const text =
      'Done.\n<tool_call>{"name": "finish", "arguments": {"outcome": "success"}}</tool_call>';
    const { prose, calls } = splitTextToolCalls(text);
    expect(prose).toBe("Done.");
    expect(calls.map((c) => [c.name, c.input])).toEqual([["finish", { outcome: "success" }]]);
  });

  it("leaves prose, cut-off blocks and unparseable blocks as they are", () => {
    for (const text of [
      "Use `<tool_call>` tags to call tools.",
      "<tool_call>\n<function=finish>\n<parameter=outcome>\nsucc",
      "<tool_call>not a call</tool_call>",
    ]) {
      expect(splitTextToolCalls(text)).toEqual({ prose: text, calls: [] });
    }
  });

  it("leaves calls quoted in Markdown code as examples, and still finds one after them", () => {
    for (const text of [
      `A call looks like this:\n\n\`\`\`xml\n${finishAsText}\n\`\`\`\n\nDon't write that.`,
      `Unclosed:\n~~~\n${finishAsText}`,
      'Inline: `<tool_call>{"name": "finish", "arguments": {}}</tool_call>` is wrong.',
      // A longer fence holds a shorter one: only a fence at least as long closes it.
      `\`\`\`\`markdown\n\`\`\`\n${finishAsText}\n\`\`\`\n\`\`\`\`\n`,
      `~~~~ xml title="call"\n${finishAsText}\n~~~~`,
      `   \`\`\`json\n<tool_call>{"name": "finish", "arguments": {}}</tool_call>\n   \`\`\``,
    ]) {
      expect(splitTextToolCalls(text)).toEqual({ prose: text, calls: [] });
    }
    const example = `Example:\n\`\`\`\n${finishAsText}\n\`\`\``;
    const { prose, calls } = splitTextToolCalls(`${example}\n\n${finishAsText}`);
    expect(prose).toBe(example);
    expect(calls.map((c) => c.name)).toEqual(["finish"]);

    // A fence of the other kind, or with text after it, doesn't close the block.
    const open = `\`\`\`\n~~~\n\`\`\` not a close\n${finishAsText}\n\`\`\``;
    expect(splitTextToolCalls(open)).toEqual({ prose: open, calls: [] });
  });

  it("leaves a block quoted, indented as code or mentioned in a sentence as text", () => {
    const json = '<tool_call>{"name": "finish", "arguments": {}}</tool_call>';
    for (const text of [
      `> ${json}`,
      `Example:\n\n    ${json}`,
      `Example:\n\n\t${json}`,
      `The model replied ${json} and stopped.`,
      `${json} is how a call looks.`,
    ]) {
      expect(splitTextToolCalls(text)).toEqual({ prose: text, calls: [] });
    }
  });

  it("keeps the block as written on the failed call", () => {
    const [call] = splitTextToolCalls(finishAsText).calls;
    if (!call) throw new Error("no call");
    const item = textCallItem("i1", call);
    expect(item).toMatchObject({ status: "failed", toolName: "finish" });
    expect(item.output?.text).toBe(finishAsText);
  });
});
