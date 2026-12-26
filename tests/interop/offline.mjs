import { Socket } from "node:net";

// The sidecar only needs to accept connections. Fail even if a connector
// catches the error and falls back to a local result.
Socket.prototype.connect = function () {
  process.exit(81);
};
