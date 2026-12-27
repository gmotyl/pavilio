import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/** A helper process under the test's control. It ends itself when its stdin closes, like the real one. */
export class FakeHelper extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  killed = false;
  get closed(): boolean {
    return this.stdin.writableEnded;
  }
  kill(): boolean {
    this.killed = true;
    return true;
  }
  held(): void {
    this.stdout.emit("data", Buffer.from("held\r\n"));
  }
  die(code: number | null = 0): void {
    this.emit("close", code);
  }
}

/** A process starter that records what it started; `running` are those not told to end. */
export function helperStarter() {
  const started: FakeHelper[] = [];
  return {
    started,
    running: () => started.filter((h) => !h.closed),
    start: (): ChildProcess => {
      const helper = new FakeHelper();
      started.push(helper);
      return helper as unknown as ChildProcess;
    },
  };
}
