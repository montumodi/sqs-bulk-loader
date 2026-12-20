"use strict";

const {describe, it} = exports.lab = require("@hapi/lab").script();
const {expect} = require("@hapi/code");
const BulkLoader = require("../src/bulkLoader");
const MockSQSClient = require("./mockSQSClient");
const MockSendMessageBatchCommand = require("./mockSendMessageBatchCommand");

const {BatchEntriesFailedError} = BulkLoader;

function createMessages(count) {
  return Array.from({"length": count}, (value, index) => ({"Id": `${index % 10}`, "MessageBody": `body-${index}`}));
}

function createLoader(clientOptions) {
  const client = new MockSQSClient(clientOptions);
  return {client, "loader": new BulkLoader(client, MockSendMessageBatchCommand)};
}

function sentBodies(client) {
  return client.commands.flatMap(command => command.input.Entries.map(entry => entry.MessageBody));
}

for (const method of ["sendBatchedMessages", "sendBatchedMessagesInParallel"]) {
  describe(`${method} (shared behaviour)`, () => {

    it("sends messages in batches of 10 to the queue and returns one response per batch in order", async () => {
      const messages = createMessages(21);
      const {client, loader} = createLoader({"delayForCall": call => (call === 1 ? 20 : 0)});

      const responses = await loader[method]("queue-url", messages);

      expect(client.commands.map(command => command.input.QueueUrl)).to.equal(["queue-url", "queue-url", "queue-url"]);
      expect(client.commands.map(command => command.input.Entries)).to.equal([messages.slice(0, 10), messages.slice(10, 20), messages.slice(20)]);
      expect(responses.map(response => response.Successful.length)).to.equal([10, 10, 1]);
    });

    it("resolves with an empty array without calling SQS when there are no messages", async () => {
      const {client, loader} = createLoader();

      expect(await loader[method]("queue-url", [])).to.equal([]);
      expect(client.commands).to.have.length(0);
    });

    it("rejects with a TypeError when messages is not an array", async () => {
      const {client, loader} = createLoader();

      for (const invalid of [undefined, {}, "abc"]) {
        // eslint-disable-next-line no-await-in-loop
        await expect(loader[method]("queue-url", invalid)).to.reject(TypeError, `messages must be an array, received: ${typeof invalid}`);
      }
      expect(client.commands).to.have.length(0);
    });

    it("resolves with Failed entries reported by SQS when throwOnFailed is not set", async () => {
      const {loader} = createLoader({"failEntryIds": ["3"]});

      const responses = await loader[method]("queue-url", createMessages(10));

      expect(responses[0].Failed).to.equal([{"Id": "3", "Code": "InvalidParameterValue", "SenderFault": true}]);
    });

    it("rejects with BatchEntriesFailedError after sending everything when throwOnFailed is set", async () => {
      const messages = createMessages(25);
      const {client, loader} = createLoader({"failEntryIds": ["3"]});

      const error = await expect(loader[method]("queue-url", messages, {"throwOnFailed": true})).to.reject(BatchEntriesFailedError, "3 message(s) were rejected by SQS");

      expect(client.commands).to.have.length(3);
      expect(error.failed.map(failure => failure.Id)).to.equal(["3", "3", "3"]);
      expect(error.failedMessages).to.equal([messages[3], messages[13], messages[23]]);
      expect(error.responses).to.have.length(3);
    });

    it("resolves normally when throwOnFailed is set and nothing failed", async () => {
      const {loader} = createLoader();

      const responses = await loader[method]("queue-url", createMessages(10), {"throwOnFailed": true});

      expect(responses[0].Successful).to.have.length(10);
    });

    it("rejects with non-Error values and frozen errors unchanged", async () => {
      const frozenError = Object.freeze(new Error("frozen"));
      for (const rejectWith of ["plain string", frozenError]) {
        const {loader} = createLoader({"rejectOnCalls": {"1": rejectWith}});
        // eslint-disable-next-line no-await-in-loop
        const rejection = await loader[method]("queue-url", createMessages(5)).catch(error => error);
        expect(rejection).to.shallow.equal(rejectWith);
      }
    });

    it("splits batches by total payload size when maxBatchBytes is set", async () => {
      const messages = [
        {"Id": "1", "MessageBody": "a".repeat(60)},
        {"Id": "2", "MessageBody": "b".repeat(60)},
        {"Id": "3", "MessageBody": "c".repeat(30)}
      ];
      const {client, loader} = createLoader();

      await loader[method]("queue-url", messages, {"maxBatchBytes": "100"});

      expect(client.commands.map(command => command.input.Entries)).to.equal([[messages[0]], [messages[1], messages[2]]]);
    });

    it("splits by count only when maxBatchBytes is null", async () => {
      const {client, loader} = createLoader();

      await loader[method]("queue-url", createMessages(11), {"maxBatchBytes": null});

      expect(client.commands.map(command => command.input.Entries.length)).to.equal([10, 1]);
    });

    it("rejects with a RangeError for an invalid maxBatchBytes", async () => {
      const {client, loader} = createLoader();

      await expect(loader[method]("queue-url", createMessages(5), {"maxBatchBytes": 0})).to.reject(RangeError, "maxBatchBytes must be a positive integer or Infinity, received: 0");
      expect(client.commands).to.have.length(0);
    });
  });
}

describe("sendBatchedMessages", () => {

  it("sends one batch at a time", async () => {
    const {client, loader} = createLoader();

    await loader.sendBatchedMessages("queue-url", createMessages(30));

    expect(client.maxInFlight).to.equal(1);
  });

  it("stops at the first failed request and reports what was and was not sent", async () => {
    const messages = createMessages(40);
    const requestError = new Error("network down");
    const {client, loader} = createLoader({"rejectOnCalls": {"2": requestError}});

    const error = await expect(loader.sendBatchedMessages("queue-url", messages)).to.reject(Error, "network down");

    expect(error).to.shallow.equal(requestError);
    expect(Object.keys(error)).to.not.include(["responses", "unsentMessages"]);
    expect(client.commands).to.have.length(2);
    expect(error.responses[0].Successful).to.have.length(10);
    expect(error.responses.slice(1)).to.equal([undefined, undefined, undefined]);
    expect(error.unsentMessages).to.equal(messages.slice(10));
  });
});

describe("sendBatchedMessagesInParallel", () => {

  it("runs at most 10 requests at once by default", async () => {
    const {client, loader} = createLoader({"delayForCall": () => 5});

    await loader.sendBatchedMessagesInParallel("queue-url", createMessages(250));

    expect(client.maxInFlight).to.equal(10);
  });

  it("uses the default concurrency when batchSize or concurrency is undefined or null", async () => {
    for (const options of [{"batchSize": undefined}, {"batchSize": null}, {"concurrency": null}, null]) {
      const {client, loader} = createLoader({"delayForCall": () => 5});
      // eslint-disable-next-line no-await-in-loop
      await loader.sendBatchedMessagesInParallel("queue-url", createMessages(150), options);
      expect(sentBodies(client)).to.have.length(150);
      expect(client.maxInFlight).to.equal(10);
    }
  });

  it("accepts the values 4.10.0 handled correctly and lets concurrency take precedence", async () => {
    const cases = [[{"batchSize": "3"}, 3], [{"batchSize": true}, 1], [{"batchSize": Infinity}, 10], [{"concurrency": 2, "batchSize": 5}, 2]];
    for (const [options, expectedConcurrency] of cases) {
      const messages = createMessages(100);
      const {client, loader} = createLoader({"delayForCall": () => 5});
      // eslint-disable-next-line no-await-in-loop
      await loader.sendBatchedMessagesInParallel("queue-url", messages, options);
      expect(sentBodies(client)).to.equal(messages.map(message => message.MessageBody));
      expect(client.maxInFlight).to.equal(expectedConcurrency);
    }
  });

  it("rejects with a RangeError, without sending anything, for an invalid concurrency", async () => {
    for (const options of [{"batchSize": 0}, {"batchSize": -1}, {"batchSize": 2.5}, {"batchSize": "abc"}, {"batchSize": false}, {"concurrency": 0}]) {
      const {client, loader} = createLoader();
      // eslint-disable-next-line no-await-in-loop
      await expect(loader.sendBatchedMessagesInParallel("queue-url", createMessages(50), options)).to.reject(RangeError, /^concurrency\/batchSize must be a positive integer/);
      expect(client.commands).to.have.length(0);
    }
  });

  it("starts the next batch as soon as any request finishes instead of waiting for the slowest", async () => {
    const {client, loader} = createLoader({"delayForCall": call => (call === 1 ? 50 : 1)});

    await loader.sendBatchedMessagesInParallel("queue-url", createMessages(60), {"concurrency": 2});

    expect(client.completedCalls.at(-1)).to.equal(1);
  });

  it("stops starting batches after a failed request, waits for in-flight ones, and reports them", async () => {
    const messages = createMessages(60);
    const {client, loader} = createLoader({
      "rejectOnCalls": {"1": new Error("throttled")},
      "delayForCall": call => (call === 1 ? 5 : 20)
    });

    const error = await expect(loader.sendBatchedMessagesInParallel("queue-url", messages, {"concurrency": 3})).to.reject(Error, "throttled");

    expect(client.commands).to.have.length(3);
    expect(client.inFlight).to.equal(0);
    expect(error.responses.map(response => response?.Successful.length)).to.equal([undefined, 10, 10, undefined, undefined, undefined]);
    expect(error.unsentMessages).to.equal([...messages.slice(0, 10), ...messages.slice(30)]);
  });
});
