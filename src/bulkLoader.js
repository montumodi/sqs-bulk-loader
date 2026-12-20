"use strict";

const {chunk, chunkBySize} = require("./chunk");

const SQS_MAX_BATCH_ENTRIES = 10;
const DEFAULT_CONCURRENCY = 10;

class BatchEntriesFailedError extends Error {
  constructor(failed, failedMessages, responses) {
    super(`${failed.length} message(s) were rejected by SQS`);
    this.name = "BatchEntriesFailedError";
    this.failed = failed;
    this.failedMessages = failedMessages;
    this.responses = responses;
  }
}

function isMissing(value) {
  return value === undefined || value === null;
}

// Strings and booleans are coerced and Infinity is allowed because 4.10.0 handled them correctly.
function toPositiveInteger(name, value) {
  const number = typeof value === "string" || typeof value === "boolean" ? Number(value) : value;
  if (!(Number.isInteger(number) || number === Infinity) || number < 1) {
    throw new RangeError(`${name} must be a positive integer or Infinity, received: ${String(value)}`);
  }
  return number;
}

// Non-enumerable so loggers that serialise errors don't dump every message body.
function attachSendContext(error, responses, unsentMessages) {
  if (error instanceof Error && Object.isExtensible(error)) {
    Object.defineProperty(error, "responses", {"value": responses, "configurable": true, "writable": true});
    Object.defineProperty(error, "unsentMessages", {"value": unsentMessages, "configurable": true, "writable": true});
  }
}

function toBatches(messages, maxBatchBytes) {
  if (!Array.isArray(messages)) {
    throw new TypeError(`messages must be an array, received: ${typeof messages}`);
  }
  if (isMissing(maxBatchBytes)) {
    return chunk(messages, SQS_MAX_BATCH_ENTRIES);
  }
  return chunkBySize(messages, SQS_MAX_BATCH_ENTRIES, toPositiveInteger("maxBatchBytes", maxBatchBytes));
}

// Stops starting new batches after the first error, but waits for in-flight ones so their responses are reported.
async function runWithConcurrency(items, concurrency, worker) {
  const results = Array.from({"length": items.length});
  const completed = Array.from({"length": items.length}, () => false);
  const errors = [];
  let nextIndex = 0;

  async function runWorker() {
    while (errors.length === 0 && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        // eslint-disable-next-line no-await-in-loop
        results[index] = await worker(items[index]);
        completed[index] = true;
      } catch (error) {
        errors.push(error);
      }
    }
  }

  await Promise.all(Array.from({"length": Math.min(concurrency, items.length)}, runWorker));
  return {results, completed, "error": errors[0], "hasError": errors.length > 0};
}

function collectFailures(batches, responses) {
  const failed = [];
  const failedMessages = [];
  batches.forEach((entries, index) => {
    for (const failure of responses[index].Failed || []) {
      failed.push(failure);
      failedMessages.push(entries.find(entry => entry.Id === failure.Id));
    }
  });
  return {failed, failedMessages};
}

class BulkLoader {
  constructor(sqsClient, SendMessageBatchCommand) {
    this.sqsClient_ = sqsClient;
    this.sendMessageBatchCommand_ = SendMessageBatchCommand;
  }

  async sendBatchedMessages(queueUrl, messages, options) {
    return this.sendBatches_(queueUrl, messages, 1, options);
  }

  async sendBatchedMessagesInParallel(queueUrl, messages, options) {
    const {concurrency, batchSize} = options || {};
    const requested = [concurrency, batchSize, DEFAULT_CONCURRENCY].find(value => !isMissing(value));
    const resolvedConcurrency = toPositiveInteger("concurrency/batchSize", requested);
    return this.sendBatches_(queueUrl, messages, resolvedConcurrency, options);
  }

  async sendBatches_(queueUrl, messages, concurrency, options) {
    const {maxBatchBytes, throwOnFailed} = options || {};
    const batches = toBatches(messages, maxBatchBytes);

    const {results, completed, error, hasError} = await runWithConcurrency(batches, concurrency, entries => {
      const command = new this.sendMessageBatchCommand_({"QueueUrl": queueUrl, "Entries": entries});
      return this.sqsClient_.send(command);
    });

    if (hasError) {
      const unsentMessages = [].concat(...batches.filter((entries, index) => !completed[index]));
      attachSendContext(error, results, unsentMessages);
      throw error;
    }

    if (throwOnFailed === true) {
      const {failed, failedMessages} = collectFailures(batches, results);
      if (failed.length > 0) {
        throw new BatchEntriesFailedError(failed, failedMessages, results);
      }
    }
    return results;
  }
}

BulkLoader.BatchEntriesFailedError = BatchEntriesFailedError;

module.exports = BulkLoader;
