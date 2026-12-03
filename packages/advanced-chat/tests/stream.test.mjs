import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { openChatStream } from "../dist/stream.js";

function setup(destroyed = false) {
  const res = new EventEmitter();
  res.destroyed = destroyed;
  const writes = [];
  res.writeHead = () => { assert.equal(res.destroyed, false); };
  res.write = (chunk) => writes.push(chunk);
  res.end = () => writes.push("end");
  const stream = openChatStream({ client: { res } });
  return { res, stream, writes };
}

test("a client that left before the chat handler starts receives no headers", () => {
  const { stream, writes } = setup(true);
  assert.equal(stream.closed, true);
  assert.equal(stream.signal.aborted, true);
  stream.send({ type: "status", payload: {} });
  assert.deepEqual(writes, []);
});

test("a disconnected chat response aborts once and accepts no more writes", () => {
  const { res, stream, writes } = setup();
  res.emit("close");
  assert.equal(stream.closed, true);
  assert.equal(stream.signal.aborted, true);
  stream.send({ type: "text", payload: { delta: "late" } });
  stream.close();
  assert.deepEqual(writes, []);
});

test("normal chat completion delivers the last event and keeps its signal live", () => {
  const { res, stream, writes } = setup();
  stream.send({ type: "done", payload: {} });
  stream.close();
  res.emit("close");
  stream.close();
  assert.deepEqual(writes, ["event: done\ndata: {}\n\n", "end"]);
  assert.equal(stream.closed, true);
  assert.equal(stream.signal.aborted, false);
});
