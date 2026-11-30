// Built by Hari - MIT License
// Coordinates "start listening" (async: IPC + getUserMedia) with an early release. A quick tap can end before api.start()
// has resolved; without this the mic could open after the user already let go. Pure logic, unit tested in node.

/**
 * @param {{api:{start:()=>Promise<{ok:boolean,code?:string,message?:string}>, stop:()=>Promise<any>, cancel:()=>Promise<any>}, mic:{start:()=>Promise<void>, stop:()=>void}}} o
 */
export function createMicGate({ api, mic }) {
  let want = false;
  let startP = Promise.resolve(false);
  return {
    /** Resolves true when the mic is open and recording; false when the user let go first (everything is closed again). Rejects with the engine's error code. */
    start() {
      want = true;
      startP = (async () => {
        const r = await api.start();
        if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code });
        if (!want) { await api.cancel(); return false; }
        await mic.start();
        if (!want) { mic.stop(); await api.cancel(); return false; }
        return true;
      })();
      return startP;
    },
    /** Release: close the mic now, wait for a pending start to settle, then fetch the transcript. */
    async stop() { want = false; mic.stop(); await startP.catch(() => {}); return api.stop(); },
    async cancel() { want = false; mic.stop(); await startP.catch(() => {}); return api.cancel(); },
    get wanted() { return want; },
  };
}
