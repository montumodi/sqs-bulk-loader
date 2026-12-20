"use strict";

// Runs against AWS Emulator (https://github.com/aws/aws-emulator). See "Running the tests" in README.md.
// The SDK reads the endpoint, credentials and region from the AWS_* environment variables.
const {expect} = require("@hapi/code");
const {after, describe, it} = exports.lab = require("@hapi/lab").script();
const {
  SQSClient,
  SendMessageBatchCommand,
  CreateQueueCommand,
  DeleteQueueCommand,
  ReceiveMessageCommand,
  DeleteMessageBatchCommand
} = require("@aws-sdk/client-sqs");
const getSqsBulkUploader = require("../src/index");

// eslint-disable-next-line n/no-process-env
if (!process.env.AWS_ENDPOINT_URL) {
  throw new Error("Set AWS_ENDPOINT_URL to the emulator endpoint so these tests never call real AWS");
}

const sqsClient = new SQSClient({});
const {sendBatchedMessages, sendBatchedMessagesInParallel} = getSqsBulkUploader(sqsClient, SendMessageBatchCommand);
const createdQueueUrls = [];

async function createQueue(fifo = false) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const {QueueUrl} = await sqsClient.send(new CreateQueueCommand({
    "QueueName": fifo ? `sqs-bulk-loader-${suffix}.fifo` : `sqs-bulk-loader-${suffix}`,
    "Attributes": fifo ? {"FifoQueue": "true"} : {}
  }));
  createdQueueUrls.push(QueueUrl);
  return QueueUrl;
}

// Receives and deletes until `expected` messages arrive or the queue stays empty for a few polls.
async function receiveAll(queueUrl, expected) {
  const bodies = [];
  let emptyPolls = 0;
  while (bodies.length < expected && emptyPolls < 3) {
    // eslint-disable-next-line no-await-in-loop
    const {Messages = []} = await sqsClient.send(new ReceiveMessageCommand({
      "QueueUrl": queueUrl,
      "MaxNumberOfMessages": 10,
      "WaitTimeSeconds": 1
    }));
    emptyPolls = Messages.length ? 0 : emptyPolls + 1;
    if (Messages.length) {
      bodies.push(...Messages.map(message => message.Body));
      // eslint-disable-next-line no-await-in-loop
      await sqsClient.send(new DeleteMessageBatchCommand({
        "QueueUrl": queueUrl,
        "Entries": Messages.map((message, index) => ({"Id": String(index), "ReceiptHandle": message.ReceiptHandle}))
      }));
    }
  }
  return bodies;
}

function createMessages(count, createBody = index => `message-${index}`) {
  return Array.from({"length": count}, (value, index) => ({"Id": String(index), "MessageBody": createBody(index)}));
}

describe("against an SQS emulator", () => {

  after(async () => {
    await Promise.all(createdQueueUrls.map(QueueUrl => sqsClient.send(new DeleteQueueCommand({QueueUrl}))));
  });

  it("delivers every message exactly once with sendBatchedMessages", async () => {
    const queueUrl = await createQueue();
    const messages = createMessages(25);

    const responses = await sendBatchedMessages(queueUrl, messages);

    expect(responses).to.have.length(3);
    expect((await receiveAll(queueUrl, 25)).sort()).to.equal(messages.map(message => message.MessageBody).sort());
  });

  it("delivers every message exactly once with sendBatchedMessagesInParallel", async () => {
    const queueUrl = await createQueue();
    const messages = createMessages(95);

    const responses = await sendBatchedMessagesInParallel(queueUrl, messages, {"concurrency": 3});

    expect(responses).to.have.length(10);
    expect((await receiveAll(queueUrl, 95)).sort()).to.equal(messages.map(message => message.MessageBody).sort());
  });

  it("keeps the order of messages in a FIFO queue with sendBatchedMessages", async () => {
    const queueUrl = await createQueue(true);
    const messages = createMessages(25).map((message, index) => ({
      ...message,
      "MessageGroupId": "group",
      "MessageDeduplicationId": `dedup-${index}`
    }));

    await sendBatchedMessages(queueUrl, messages);

    expect(await receiveAll(queueUrl, 25)).to.equal(messages.map(message => message.MessageBody));
  });

  it("avoids BatchRequestTooLong for large messages when maxBatchBytes is set", async () => {
    const queueUrl = await createQueue();
    const messages = createMessages(6, index => `${index}`.padEnd(200 * 1024, "x"));

    const error = await sendBatchedMessages(queueUrl, messages).catch(rejection => rejection);
    expect(error.name).to.equal("BatchRequestTooLong");
    expect(error.unsentMessages).to.equal(messages);

    const responses = await sendBatchedMessages(queueUrl, messages, {"maxBatchBytes": 1048576});
    expect(responses).to.have.length(2);
    expect((await receiveAll(queueUrl, 6)).map(body => body[0]).sort()).to.equal(["0", "1", "2", "3", "4", "5"]);
  });

  it("reports messages SQS rejects individually, and throws for them with throwOnFailed", async () => {
    const queueUrl = await createQueue();
    const messages = createMessages(12, index => (index === 4 ? "invalid \u0000 character" : `message-${index}`));

    const responses = await sendBatchedMessagesInParallel(queueUrl, messages);
    expect(responses[0].Failed.map(failure => failure.Code)).to.equal(["InvalidMessageContents"]);

    const error = await sendBatchedMessagesInParallel(queueUrl, messages, {"throwOnFailed": true}).catch(rejection => rejection);
    expect(error).to.be.an.instanceof(getSqsBulkUploader.BatchEntriesFailedError);
    expect(error.failedMessages).to.equal([messages[4]]);
    expect(await receiveAll(queueUrl, 22)).to.have.length(22);
  });
});
