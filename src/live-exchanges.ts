// SPDX-License-Identifier: MPL-2.0

import { createConnection, type Socket } from "node:net";
import { type ExchangeRecord, type LiveExchangeJournal } from "./live-exchange-journal";

export interface Exchange {
  ordinal: number;
  tick: string;
  request: string;
  collect?: true;
}

const maximumPayload = 2 * 65536;
const replyLimit = maximumPayload * 2 + 512;
export const isExchangePayload = (value: unknown): value is string => typeof value === "string" &&
  value.length <= maximumPayload && value.length % 2 === 0 && !/[^0-9a-f]/.test(value);

export function isExchangeResponse(value: unknown, collect?: true): value is string {
  if (!isExchangePayload(value)) return false;
  if (!collect) return true;
  return pushCount(value) !== undefined;
}

export function pushCount(value: string) {
  const bytes = Buffer.from(value, "hex");
  let count = 0;
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 4 > bytes.length) return undefined;
    offset += 4 + bytes.readUInt32BE(offset);
    if (offset > bytes.length) return undefined;
    count++;
  }
  return count;
}

export function readExchange(value: unknown): Exchange {
  const entry = value as Partial<Exchange> | null;
  if (!entry || typeof entry.ordinal !== "number" || !Number.isSafeInteger(entry.ordinal) || entry.ordinal < 0 ||
      typeof entry.tick !== "string" || !/^(?:0|[1-9]\d{0,19})(?![\s\S])/.test(entry.tick) ||
      !isExchangePayload(entry.request) ||
      (entry.collect !== undefined && (entry.collect !== true || entry.request !== "")))
    throw Error("Invalid live simulation exchange.");
  return { ordinal: entry.ordinal, tick: entry.tick, request: entry.request,
    ...(entry.collect ? { collect: true } : {}) };
}

export class LiveExchanges {
  private readonly history: ExchangeRecord[];
  private socket?: Socket;
  private pending?: { entry: Exchange; lookup: boolean; finish: (error?: Error, response?: string) => void };
  private failure?: Error;
  private users = 0;
  private pushes: Buffer[] = [];
  private pushBytes = 0;
  private pushThrough: number;

  constructor(private readonly socketPath: string | undefined, readonly journal?: LiveExchangeJournal,
              private readonly lookup = false) {
    this.history = journal?.records ?? [];
    this.pushThrough = this.history.findLast(record => record.pushThrough !== undefined)?.pushThrough ?? 0;
  }

  retain() { this.users++; }

  release() {
    if (--this.users === 0) {
      this.pending?.finish(Error("The simulation closed during an external exchange."));
      this.socket?.destroy();
    }
  }

  checkCursor(tick: string, ordinal: number) {
    const time = BigInt(tick);
    const previous = this.history[ordinal - 1];
    const next = this.history[ordinal];
    if (ordinal > this.history.length ||
        (previous && BigInt(previous.tick) > time) ||
        (next && BigInt(next.tick) <= time))
      throw Error("Replay diverged from the external exchange history at tick " + tick + ".");
  }

  async exchange(entry: Exchange, replayOnly: boolean) {
    const observed = this.history[entry.ordinal];
    if (observed) {
      this.checkRequest(entry, observed);
      return observed.response;
    }
    if (replayOnly || entry.ordinal !== this.history.length)
      throw Error("No recorded external exchange at tick " + entry.tick + ".");
    if (!this.socketPath)
      throw Error("The archived external exchange history ends before tick " + entry.tick +
        ". Restore with the original service and journal to continue.");
    const previous = this.history.at(-1);
    if (previous && BigInt(entry.tick) < BigInt(previous.tick))
      throw Error("The external exchange tick moved backwards.");
    if (this.failure) throw this.failure;
    if (this.pending) throw Error("An external exchange is already in flight.");
    const resumable = Boolean(entry.collect && this.journal?.pushResume);
    const reserved = this.journal && await this.journal.reserve(entry.ordinal);
    if (reserved === false) {
      if (!this.lookup && !resumable)
        throw Error("The external exchange journal already reserved ordinal " + entry.ordinal +
          ". A request with an unknown outcome cannot be resent.");
      const recorded = await this.journal!.completed(entry.ordinal);
      if (recorded) {
        this.checkRequest(entry, recorded);
        await this.journal!.acceptCompleted(recorded);
        if (recorded.pushThrough !== undefined) {
          this.disconnect("The durable push cursor advanced in another session.");
          this.pushThrough = recorded.pushThrough;
        }
        return recorded.response;
      }
    }
    if (resumable)
      await this.journal!.bindPushCollection(entry, this.pushThrough, reserved === true);
    if (!this.users) throw Error("The simulation closed before sending the external exchange.");
    const response = await this.send(entry, reserved === false && !resumable).catch(error => {
      if (resumable && error instanceof InterruptedCollection && this.users)
        return this.send(entry, false);
      throw error;
    });
    const recorded = { ...entry, response, ...(resumable ? { pushThrough: this.pushThrough } : {}) };
    if (this.journal) await this.journal.complete(recorded);
    else this.history.push(recorded);
    return response;
  }

  private checkRequest(entry: Exchange, recorded: Exchange) {
    if (recorded.tick !== entry.tick || recorded.request !== entry.request || recorded.collect !== entry.collect)
      throw Error("Replay diverged from external exchange " + entry.ordinal + " at tick " + entry.tick + ".");
  }

  private send(entry: Exchange, lookup: boolean): Promise<string> {
    const socket = this.socket && !this.socket.destroyed && !this.socket.readableEnded
      ? this.socket : this.connect();
    return new Promise((resolve, reject) => {
      const resumable = entry.collect && this.journal?.pushResume && !lookup;
      const timeout = setTimeout(() => this.rejectExchange("External service reply timed out."), 4000);
      this.pending = {
        entry,
        lookup,
        finish: (error, response) => {
          clearTimeout(timeout);
          this.pending = undefined;
          if (error) reject(error);
          else resolve(response!);
        },
      };
      const journalId = this.journal?.id;
      const frame = lookup ? { lookup: true, ordinal: entry.ordinal, journalId }
        : { ...entry, journalId, ...(resumable ? { pushAfter: this.pushThrough } : {}) };
      socket.write(JSON.stringify(frame) + "\n", error => {
        if (error && this.socket === socket && this.pending?.entry.ordinal === entry.ordinal)
          this.disconnect(error.message);
      });
    });
  }

  private rejectExchange(detail: string) {
    this.failure ??= Error(detail + " An exchange with an unknown outcome cannot be resent.");
    this.pending?.finish(this.failure);
    this.socket?.destroy();
  }

  private disconnect(detail: string) {
    const pending = this.pending;
    if (this.journal?.pushResume && (!pending || (pending.entry.collect && !pending.lookup))) {
      const socket = this.socket;
      this.socket = undefined;
      this.pushes = [];
      this.pushBytes = 0;
      pending?.finish(new InterruptedCollection(detail));
      socket?.destroy();
    } else {
      this.rejectExchange(detail);
    }
  }

  private receive(frame: string) {
    const reply = JSON.parse(frame);
    if (reply && Object.hasOwn(reply, "push")) {
      const sequenced = this.journal?.pushResume;
      if (!isExchangePayload(reply.push) || Object.keys(reply).length !== (sequenced ? 2 : 1) ||
          (sequenced && (!Number.isSafeInteger(reply.sequence) ||
            reply.sequence !== this.pushThrough + this.pushes.length + 1)))
        throw Error("Invalid external service push.");
      const size = reply.push.length / 2;
      if (this.pushBytes + 4 + size > maximumPayload / 2)
        throw Error("External service pushes exceed the collection size limit.");
      const message = Buffer.alloc(4 + size);
      message.writeUInt32BE(size);
      message.write(reply.push, 4, size, "hex");
      this.pushes.push(message);
      this.pushBytes += message.length;
      return;
    }
    const pending = this.pending;
    if (!pending || reply?.ordinal !== pending.entry.ordinal)
      throw Error("Invalid external service reply.");
    if (pending.lookup) {
      if (reply.journalId !== this.journal?.id || !["completed", "unknown"].includes(reply.lookup))
        throw Error("Invalid external service lookup reply.");
      if (reply.lookup === "unknown") throw Error("External service has no completed reply for this request.");
      this.checkRequest(pending.entry, readExchange(reply));
    }
    if (!isExchangeResponse(reply.response, pending.entry.collect))
      throw Error("Invalid external service reply.");
    if (pending.entry.collect && !pending.lookup) {
      if (reply.response !== "") throw Error("The external collection barrier requires an empty acknowledgment.");
      if (this.journal?.pushResume) {
        if (!Number.isSafeInteger(reply.pushThrough) || reply.pushThrough !== this.pushThrough + this.pushes.length)
          throw Error("The external collection acknowledgment disagrees with the received push sequence.");
        this.pushThrough = reply.pushThrough;
      }
      const response = Buffer.concat(this.pushes, this.pushBytes).toString("hex");
      this.pushes = [];
      this.pushBytes = 0;
      pending.finish(undefined, response);
    } else {
      pending.finish(undefined, reply.response);
    }
  }

  private connect() {
    if (!this.socketPath) throw Error("The external exchange archive is read-only.");
    const socket = createConnection(this.socketPath);
    this.socket = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (this.socket !== socket) return;
      buffer += chunk;
      try {
        let start = 0;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n", start)) {
          if (end - start > replyLimit) throw Error("External service frame exceeds the size limit.");
          this.receive(buffer.slice(start, end));
          start = end + 1;
        }
        buffer = buffer.slice(start);
        if (buffer.length > replyLimit) throw Error("External service frame exceeds the size limit.");
      } catch (error) {
        this.rejectExchange(error instanceof Error ? error.message : String(error));
      }
    });
    socket.on("error", error => {
      if (this.socket === socket && this.pending) this.disconnect(error.message);
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      if (this.pending || this.journal?.pushResume) this.disconnect("External service disconnected before replying.");
      else if (this.pushBytes || buffer.length)
        this.rejectExchange("External service disconnected with uncollected or incomplete pushes.");
      this.socket = undefined;
    });
    return socket;
  }
}

class InterruptedCollection extends Error {}
