// Hold new writes only while a visible, previously authenticated tab checks
// its cookie. Never retain a request across tabs, navigation or a failed check.
export class SessionWriteGate {
  pending = null;
  generation = 0;

  discardHeldWrites() {
    // Keep the check in force for new requests until it actually settles.
    this.generation++;
  }

  begin() {
    this.pending?.finish(false);
    let resolve;
    const ready = new Promise((done) => {
      resolve = done;
    });
    const finish = (allowed) => {
      if (this.pending?.ready !== ready) return;
      this.pending = null;
      resolve(allowed);
    };
    this.pending = { ready, finish };
    return finish;
  }

  async dispatch(send, stillCurrent, signal) {
    const check = this.pending;
    const generation = this.generation;
    if (check) {
      signal?.throwIfAborted();
      const allowed = await check.ready;
      signal?.throwIfAborted();
      if (
        !allowed ||
        this.pending ||
        generation !== this.generation ||
        !stillCurrent()
      )
        throw new Error("账号状态已变化，本次未提交。请核对账号后再试。");
    }
    return send();
  }
}
