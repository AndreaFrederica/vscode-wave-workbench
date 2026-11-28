// SPDX-License-Identifier: MPL-2.0
const { once } = require("node:events");
const { createServer } = require("node:net");
const { createInterface } = require("node:readline");

async function startExchangeService(path) {
  const sockets = new Set();
  const requests = [];
  const lookups = [];
  const collections = [];
  let connections = 0;
  const service = { requests, lookups, collections, get connections() { return connections; }, dropReply: false,
    lookupReply: recorded => recorded };
  service.push = (...messages) => {
    for (const socket of sockets)
      for (const push of messages) socket.write(JSON.stringify({ push }) + "\n");
  };
  const server = createServer(socket => {
    const connection = ++connections;
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    createInterface({ input: socket }).on("line", line => {
      const entry = JSON.parse(line);
      if (entry.collect === true) {
        collections.push(entry);
        if (service.handleCollect) {
          service.handleCollect(entry, socket);
          return;
        }
        const pushes = service.beforeCollect?.(entry) ?? [];
        const after = service.afterCollect?.(entry) ?? [];
        const frames = [...pushes.map(push => ({ push })), { ordinal: entry.ordinal, response: "" },
          ...after.map(push => ({ push }))];
        socket.write(frames.map(frame => JSON.stringify(frame)).join("\n") + "\n");
        return;
      }
      if (entry.lookup === true) {
        lookups.push(entry);
        const recorded = service.lookupReply(requests.find(row =>
          row.journalId === entry.journalId && row.ordinal === entry.ordinal));
        const reply = recorded ? { ...recorded, lookup: "completed" }
          : { ...entry, lookup: "unknown" };
        socket.write(JSON.stringify(reply) + "\n");
        return;
      }
      const value = Number.parseInt(entry.request.slice(0, 2), 16);
      const response = Buffer.from([value ^ 165, entry.ordinal & 255]).toString("hex");
      requests.push({ connection, ...entry, response });
      if (service.dropReply) socket.destroy();
      else socket.write(JSON.stringify({ ordinal: entry.ordinal, response }) + "\n");
    });
  });
  server.listen(path);
  await once(server, "listening");
  service.disconnect = async () => {
    await Promise.all([...sockets].map(socket => {
      const closed = once(socket, "close");
      socket.end();
      return closed;
    }));
  };
  service.close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  };
  return service;
}

module.exports = { startExchangeService };
