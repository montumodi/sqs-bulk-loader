"use strict";

const {describe, it} = exports.lab = require("@hapi/lab").script();
const {expect} = require("@hapi/code");
const {chunkBySize, messageByteLength} = require("../src/chunk");

describe("messageByteLength", () => {

  it("counts UTF-8 bytes of the body and the name, type and value of every attribute", () => {
    const message = {
      "MessageBody": "é€",
      "MessageAttributes": {"key": {"DataType": "String", "StringValue": "abc"}},
      "MessageSystemAttributes": {"AWSTraceHeader": {"DataType": "Binary", "BinaryValue": Buffer.from([1, 2, 3, 4])}}
    };

    expect(messageByteLength(message)).to.equal(5 + (3 + 6 + 3) + (14 + 6 + 4));
  });
});

describe("chunkBySize", () => {

  it("returns no chunks for no messages", () => {
    expect(chunkBySize([], 10, 100)).to.equal([]);
  });

  it("never puts more than maxEntries messages in a chunk", () => {
    const messages = Array.from({"length": 5}, () => ({"MessageBody": "x"}));

    expect(chunkBySize(messages, 2, 100).map(group => group.length)).to.equal([2, 2, 1]);
  });

  it("starts a new chunk when the next message would exceed maxBytes, keeping oversized messages on their own", () => {
    const messages = [{"MessageBody": "a".repeat(150)}, {"MessageBody": "b".repeat(40)}, {"MessageBody": "c".repeat(60)}, {"MessageBody": "d".repeat(1)}];

    expect(chunkBySize(messages, 10, 100)).to.equal([[messages[0]], [messages[1], messages[2]], [messages[3]]]);
  });
});
