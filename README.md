# AWS SQS Bulk Loader

A set of functions to help sending bulk messages in sequence or parallel to AWS SQS.

## What's new in 4.11

There are no API changes, and the library code still runs on the same Node.js versions as before. A few calls that used to resolve while silently sending the wrong messages now reject instead. Those are listed below.

  - New `options` for both functions: `concurrency` (alias of `batchSize`), `maxBatchBytes` and `throwOnFailed`. See [API](#api).
  - `sendBatchedMessagesInParallel` now keeps every concurrency slot busy instead of waiting for the slowest request in each group.
  - Invalid input now rejects with a clear error instead of silently sending nothing or duplicating messages:
    - `messages` that isn't an array rejects with a `TypeError`.
    - `batchSize`/`concurrency` that isn't a positive integer or `Infinity` rejects with a `RangeError`. Before, `0` sent nothing, negative or fractional values dropped messages, and numeric strings such as `"5"` duplicated them. `undefined`/`null` now falls back to the default instead of sending nothing, and numeric strings are converted to numbers.
  - `sendBatchedMessages` with a missing `messages` argument still rejects, but with a clearer `TypeError` message.
  - When a request fails, the original error is still what the promise rejects with. It now also has non-enumerable `responses` and `unsentMessages` properties, so you can retry safely without them showing up in logged or serialised errors. See [Handling failures](#handling-failures).
  - No runtime dependencies any more (`batch-promises` was removed).

## Migration steps from Version 3 to Version 4

  - Add `@aws-sdk/client-sqs` as peer dependency instead of `aws-sdk`
  - Rest of the code should work as it is. The response structure has changed slightly.
    More information can be found [here](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/clients/client-sqs/interfaces/sendmessagebatchcommandoutput.html)

[![Known Vulnerabilities](https://snyk.io/test/github/montumodi/sqs-bulk-loader/badge.svg)](https://snyk.io/test/github/montumodi/sqs-bulk-loader)
[![CI](https://github.com/montumodi/sqs-bulk-loader/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/montumodi/sqs-bulk-loader/actions/workflows/ci.yml)

[![NPM](https://nodei.co/npm/sqs-bulk-loader.png?downloads=true)](https://www.npmjs.com/package/sqs-bulk-loader/)

## How to install

```
npm install sqs-bulk-loader
```

`@aws-sdk/client-sqs` is peer dependency for this package. Make sure it is installed.

To use `aws-sdk` version 2, please use [version 3](https://www.npmjs.com/package/sqs-bulk-loader/v/3.5.0) of this package.

```
npm install sqs-bulk-loader@3
```

## Running the tests

`npm test`

This runs ESLint and then the test suite, which must keep 100% code coverage. Development tooling requires Node.js 20.19 or later.

`npm run test:integration`

This runs the library against [AWS Emulator](https://github.com/aws/aws-emulator), AWS's open-source local emulator of the AWS APIs, to check real SQS behaviour such as `BatchRequestTooLong`, per-message `Failed` entries and FIFO ordering. It needs Docker or Podman and `curl`. The script builds the emulator image from [integration-test/Dockerfile](integration-test/Dockerfile) the first time (set `REBUILD_EMULATOR=1` to pick up a newer emulator), starts it with telemetry off, runs the tests with its throwaway credentials, and stops it. CI runs these tests on every push and pull request.

The `premajor`, `preminor`, and `prepatch` release hooks run both `npm test` and `npm run test:integration`. Make sure Docker or Podman is available before running `npm run minor`, `npm run major`, or `npm run patch`. The GitHub publish workflow also requires both unit and integration test jobs to pass before publishing.

### Getting started

Basic syntax is:

```js
const {sendBatchedMessages, sendBatchedMessagesInParallel} = require("sqs-bulk-loader")();

const messages = [
  {
    "Id": "1",
    "MessageBody": '{"key1": "value1"}'
  },
  {
    "Id": "2",
    "MessageBody": '{"key2": "value2"}'
  }
];

// this needs to be in async function
const response = await sendBatchedMessages("someQueueUrl", messages);
console.log(response)

// OR you can use normal promise style as well.
sendBatchedMessages("someQueueUrl", messages)
  .then(response => console.log(response));

```

In case you need to inject the `@aws-sdk/client-sqs` with custom settings. It can be done like this

```js
const {SQSClient} = require("@aws-sdk/client-sqs");
const sqsClient = new SQSClient({"region": "eu-west-2"});
const {sendBatchedMessages, sendBatchedMessagesInParallel} = require("sqs-bulk-loader")(sqsClient);
```

### API

### sendBatchedMessages

### sendBatchedMessages(queueUrl, messages, [options]) ⇒ <code>Promise</code>
Function - Sends the messages passed in batches of 10, one batch at a time

**Returns**: <code>Promise</code> - resolves with an array containing one [SendMessageBatchCommandOutput](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/sqs/command/SendMessageBatchCommand/) per batch, in order. Rejects if a request fails, see [Handling failures](#handling-failures).

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| queueUrl | <code>String</code> |  | SQS queue url |
| messages | <code>Array</code> |  | Array of messages as per `SendMessageBatchCommand`'s `Entries` |
| [options] | <code>Object</code> | <code>{}</code> | See [Options](#options). `concurrency`/`batchSize` are ignored here. |

### sendBatchedMessagesInParallel

### sendBatchedMessagesInParallel(queueUrl, messages, [options]) ⇒ <code>Promise</code>
Function - Sends the messages passed in batches of 10, running several batch requests in parallel

**Returns**: <code>Promise</code> - resolves with an array containing one [SendMessageBatchCommandOutput](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/sqs/command/SendMessageBatchCommand/) per batch, in the same order as the messages. Rejects if a request fails, see [Handling failures](#handling-failures).

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| queueUrl | <code>String</code> |  | SQS queue url |
| messages | <code>Array</code> |  | Array of messages as per `SendMessageBatchCommand`'s `Entries` |
| [options] | <code>Object</code> | <code>{"concurrency": 10}</code> | See [Options](#options). |

More details - https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/sqs/command/SendMessageBatchCommand/

### Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| concurrency | <code>Number</code> | <code>10</code> | `sendBatchedMessagesInParallel` only. Maximum number of batch requests in flight at once. Must be a positive integer or `Infinity` (all at once). Numeric strings are accepted. `undefined`/`null` uses the default. |
| batchSize | <code>Number</code> | <code>10</code> | Older name for `concurrency`, kept for compatibility. If both are set, `concurrency` wins. It does **not** change the number of messages per batch, which is always at most 10 (the SQS limit). |
| maxBatchBytes | <code>Number</code> |  | When set, a batch is also closed before its total payload (message bodies plus attribute names, types and values) would exceed this many bytes. Useful to avoid `BatchRequestTooLong` errors with large messages; SQS currently allows up to `1048576` (1 MiB) per batch. A single message larger than the limit is sent on its own. When not set, batches are split by count only. |
| throwOnFailed | <code>Boolean</code> | <code>false</code> | When `true`, the promise rejects with a `BatchEntriesFailedError` if SQS reported any message in a response's `Failed` list. All batches are still sent first. |

```js
const {sendBatchedMessagesInParallel} = require("sqs-bulk-loader")();

const responses = await sendBatchedMessagesInParallel("someQueueUrl", messages, {
  "concurrency": 5,
  "maxBatchBytes": 1048576,
  "throwOnFailed": true
});
```

### Handling failures

There are two kinds of failure.

**Individual messages rejected by SQS.** SQS answers a batch request with HTTP 200 even when some messages in it are rejected; those are listed in the response's `Failed` array. By default the promise still resolves, so check `Failed` on each response:

```js
const responses = await sendBatchedMessages("someQueueUrl", messages);
const failed = responses.flatMap(response => response.Failed || []);
```

Or set `throwOnFailed: true` to get a rejection instead. The error is a `BatchEntriesFailedError` (exported as `require("sqs-bulk-loader").BatchEntriesFailedError`) with these properties:

| Property | Description |
| --- | --- |
| failed | All `Failed` entries reported by SQS |
| failedMessages | The original messages that failed, in the same order as `failed` |
| responses | All responses, one per batch |

**A batch request fails** (for example network errors, throttling or `BatchRequestTooLong`). The promise rejects with the original error from the AWS SDK, and no new batches are started. `sendBatchedMessagesInParallel` waits for requests already in flight to finish before rejecting. The error gets two extra non-enumerable properties (they are not added if the error is not an `Error` instance or is frozen):

| Property | Description |
| --- | --- |
| responses | One entry per batch, in order. Contains the response for batches that were sent successfully and `undefined` for the rest |
| unsentMessages | Messages from every batch that did not get a successful response. Pass these back in to retry |

```js
try {
  await sendBatchedMessagesInParallel("someQueueUrl", messages);
} catch (error) {
  // A request that failed with a timeout may still have reached SQS, so make your consumers idempotent
  // or use FIFO deduplication if duplicates matter.
  await sendBatchedMessagesInParallel("someQueueUrl", error.unsentMessages);
}
```
