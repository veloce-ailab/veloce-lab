import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, Operation } from "../dist/index.js";

function createRuntime() {
  let service;
  apply({
    registerComponent(name, value) {
      if (name === "agent-runtime") service = value;
    },
  });
  return service;
}

class CustomDeployOperation extends Operation {
  type = "plugin.deploy";

  async execute(ctx) {
    await ctx.emitUpdate?.({ title: `Deploying ${this.input.env}`, meta: [this.input.env] });
    return { env: this.input.env, deployed: true };
  }

  toModelFeedback(output) {
    return {
      kind: "message",
      role: "user",
      content: `Deploy to ${output.env} finished.`,
    };
  }
}

test("plugins can register custom Operation subclasses and dispatch them from external sources", async () => {
  const runtime = createRuntime();
  const dispose = runtime.registerOperation({
    type: "plugin.deploy",
    description: "Deploy build artifact to a target environment.",
    create: (intent) => new CustomDeployOperation(intent),
  });

  const updates = [];
  const { snapshot, feedback } = await runtime.dispatchOperation(
    {
      id: "deploy-1",
      type: "plugin.deploy",
      source: "external",
      sourceId: "ci-webhook",
      input: { env: "staging" },
    },
    { round: 1 },
    (snap, phase) => { updates.push({ status: snap.status, phase, title: snap.title }); },
  );

  assert.equal(snapshot.type, "plugin.deploy");
  assert.equal(snapshot.source, "external");
  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.title, "Deploying staging");
  assert.deepEqual(snapshot.meta, ["staging"]);
  assert.deepEqual(snapshot.output, { env: "staging", deployed: true });
  assert.deepEqual(feedback, {
    kind: "message",
    role: "user",
    content: "Deploy to staging finished.",
  });
  assert.equal(updates.length, 3);
  assert.equal(updates[0].phase, "running");
  assert.equal(updates.at(-1).phase, "settled");

  dispose();
  assert.equal(runtime.operations.has("plugin.deploy"), false);
});

test("runTurn executes adapter-emitted reasoning and externally injected operations alongside tool calls", async () => {
  const runtime = createRuntime();
  const seenOps = [];
  let externalQueue = [
    {
      id: "ctx-1",
      type: "context.inject",
      source: "external",
      sourceId: "tool-jobs",
      meta: ["tool-jobs"],
      input: { content: "Typecheck passed (from the previous job).", injectIntoModel: true },
    },
  ];
  const modelRequests = [];

  const result = await runtime.runTurn({
    initial: {
      content: "",
      reasoning: "Checking mobile scroll behavior first.",
      toolCalls: [
        { id: "call-1", function: { name: "run_command", arguments: JSON.stringify({ command: "npm test" }) } },
      ],
      finishReason: "tool_calls",
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 0,
    },
    messages: [{ role: "user", content: "Fix scroll" }],
    tools: [{ name: "run_command", execute: async () => ({ exit_code: 0, output: "ok" }) }],
    maxToolRounds: 5,
    executeTool: async (tool, args) => tool.execute(args),
    drainExternalOperations: () => externalQueue.splice(0),
    onOperation: (snap, phase) => {
      if (phase === "settled") seenOps.push({ id: snap.id, type: snap.type, source: snap.source, status: snap.status });
    },
    requestNext: async (conversation) => {
      modelRequests.push(conversation.map((m) => ({ role: m.role, content: m.content })));
      return {
        content: "All fixed!",
        reasoning: "Tests and typecheck both passed.",
        toolCalls: [],
        finishReason: "stop",
        inputTokens: 15,
        outputTokens: 8,
        cachedInputTokens: 0,
      };
    },
  });

  assert.equal(result.content, "All fixed!");
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(
    seenOps.map((o) => [o.type, o.source, o.status]),
    [
      ["reasoning", "model", "completed"],
      ["tool_call", "model", "completed"],
      ["context.inject", "external", "completed"],
      ["reasoning", "model", "completed"],
    ],
  );
  // External context injection must have been appended into the conversation sent to the next model round.
  assert.equal(modelRequests.length, 1);
  assert.equal(modelRequests[0].at(-1).content, "Typecheck passed (from the previous job).");
});

test("dispatchOperation captures concrete error from failed/rejected tool payloads and thrown objects/causes", async () => {
  const runtime = createRuntime();

  const failedOut = {
    task_id: "t1",
    status: "failed",
    output: "$ npm test\nexit code: 1\nFAIL",
    error: "exit code 1",
  };
  const failedRes = await runtime.dispatchOperation(
    { id: "op-fail", type: "tool_call", source: "model", input: { name: "run_command", arguments: {} } },
    {
      round: 1,
      tools: [{ name: "run_command", execute: async () => failedOut }],
      executeTool: async (tool, args) => tool.execute(args),
    },
  );
  assert.equal(failedRes.snapshot.status, "failed");
  assert.equal(failedRes.snapshot.error, "exit code 1");
  assert.deepEqual(JSON.parse(failedRes.feedback.content), failedOut);

  const rejectedRes = await runtime.dispatchOperation(
    { id: "op-rej", type: "tool_call", source: "model", input: { name: "run_command", arguments: {} } },
    {
      round: 1,
      tools: [{ name: "run_command", execute: async () => ({ status: "rejected", reason: "User rejected" }) }],
      executeTool: async (tool, args) => tool.execute(args),
    },
  );
  assert.equal(rejectedRes.snapshot.status, "failed");
  assert.equal(rejectedRes.snapshot.error, "User rejected");

  const thrownObjRes = await runtime.dispatchOperation(
    { id: "op-throw-obj", type: "tool_call", source: "model", input: { name: "run_command", arguments: {} } },
    {
      round: 1,
      tools: [{ name: "run_command", execute: async () => { throw { error_message: "EACCES: permission denied" }; } }],
      executeTool: async (tool, args) => tool.execute(args),
    },
  );
  assert.equal(thrownObjRes.snapshot.status, "failed");
  assert.equal(thrownObjRes.snapshot.error, "EACCES: permission denied");

  const thrownCauseRes = await runtime.dispatchOperation(
    { id: "op-throw-cause", type: "tool_call", source: "model", input: { name: "run_command", arguments: {} } },
    {
      round: 1,
      tools: [{ name: "run_command", execute: async () => { throw new Error("", { cause: new Error("ECONNREFUSED") }); } }],
      executeTool: async (tool, args) => tool.execute(args),
    },
  );
  assert.equal(thrownCauseRes.snapshot.status, "failed");
  assert.equal(thrownCauseRes.snapshot.error, "ECONNREFUSED");
});
