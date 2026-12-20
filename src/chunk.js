"use strict";

function chunk(arr, size) {
  return Array.from({"length": Math.ceil(arr.length / size)}, (value, index) => arr.slice(index * size, index * size + size));
}

function byteLength(value) {
  if (typeof value === "string") {
    return Buffer.byteLength(value, "utf8");
  }
  if (value instanceof Uint8Array) {
    return value.byteLength;
  }
  return 0;
}

function attributesByteLength(attributes) {
  return Object.entries(attributes || {}).reduce((total, [name, attribute]) => total +
    byteLength(name) +
    byteLength(attribute.DataType) +
    byteLength(attribute.StringValue) +
    byteLength(attribute.BinaryValue), 0);
}

function messageByteLength(message) {
  return byteLength(message.MessageBody) +
    attributesByteLength(message.MessageAttributes) +
    attributesByteLength(message.MessageSystemAttributes);
}

// A message larger than maxBytes still gets its own chunk so SQS can report it, rather than it being dropped.
function chunkBySize(messages, maxEntries, maxBytes) {
  const chunks = [];
  let current = [];
  let currentBytes = 0;
  for (const message of messages) {
    const size = messageByteLength(message);
    const isFull = current.length === maxEntries || currentBytes + size > maxBytes;
    if (current.length > 0 && isFull) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(message);
    currentBytes += size;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

module.exports = {
  chunk,
  chunkBySize,
  messageByteLength
};
