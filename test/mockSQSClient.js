"use strict";

function delay(ms) {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

// Mimics SQS SendMessageBatch: entries whose Id is in failEntryIds are reported in Failed (omitted when empty).
class MockSQSClient {

  constructor({failEntryIds = [], rejectOnCalls = {}, delayForCall = () => 0} = {}) {
    this.failEntryIds_ = failEntryIds;
    this.rejectOnCalls_ = rejectOnCalls;
    this.delayForCall_ = delayForCall;
    this.commands = [];
    this.inFlight = 0;
    this.maxInFlight = 0;
    this.completedCalls = [];
  }

  async send(command) {
    this.commands.push(command);
    const call = this.commands.length;
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    await delay(this.delayForCall_(call));
    this.inFlight -= 1;
    this.completedCalls.push(call);

    if (call in this.rejectOnCalls_) {
      throw this.rejectOnCalls_[call];
    }
    const {Entries} = command.input;
    const response = {"Successful": Entries.filter(entry => !this.failEntryIds_.includes(entry.Id)).map(entry => ({"Id": entry.Id}))};
    const failed = Entries.filter(entry => this.failEntryIds_.includes(entry.Id)).map(entry => ({"Id": entry.Id, "Code": "InvalidParameterValue", "SenderFault": true}));
    if (failed.length > 0) {
      response.Failed = failed;
    }
    return response;
  }
}

module.exports = MockSQSClient;
