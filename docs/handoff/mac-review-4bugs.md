<!-- Built by Hari - MIT License -->
# Mac review: the 4 Swift bugs, checked against the Node side

Checked against `origin/feat/win-sync-roles` (win/services/sync, win/ai/core/src/safepath.js). Node is NOT edited here. The Swift fixes are on `fix/apple-review`.

## 1. Peer role default (CRITICAL): Node has it
`win/services/sync/index.js:146`
`const recordedPeerRole = (said) => (roles.ROLES.includes(said) ? said : (role() === 'hub' ? 'satellite' : 'hub'));`
Used at :511 (responder) and :541 (joiner). Two satellites that pass no role record each other as hub, which opens memory/notes exchange (`roles.sensitiveAllowed`, roles.js:25) and the wipe gate (index.js:315, :609).
Fix: `const recordedPeerRole = (said) => (roles.ROLES.includes(said) ? said : 'satellite');` and make the UI/CLI pass the role the person chose. Fail closed in `plan` (index.js:~149): treat an unknown `peer.role` as "no sensitive data": `sens = !!peer.role && roles.sensitiveAllowed(me, peer.role)`.

## 2. Symlink leaf escapes the trash roots (CRITICAL): Node is NOT affected, one gap
`win/ai/core/src/safepath.js:44-45` rejects a symlink leaf outright, and :47-48 compares the realpath with the real root, so `Documents/alias/item` is refused. The gap is small: the sensitive-name test at :40-41 is lexical only, so `Documents/aliasToSsh/key` (alias to `Documents/.ssh`) passes both checks.
Fix (after :47): `if (path.relative(realRoot, real).split(path.sep).some((s) => SENSITIVE_NAMES.has(s.toLowerCase()))) throw new Error('that folder holds app or credential data and is off limits');`

## 3. Number to Int trap (CRITICAL): Node cannot crash, but does not validate
`win/services/sync/index.js:413` stores `spec: r.spec` unchecked (any JSON value). JS does not trap, but a peer can store a string, NaN-like or huge value that later code may treat as a number.
Fix: `const spec = Number.isSafeInteger(r.spec) && r.spec >= 0 && r.spec <= 1e6 ? r.spec : null; if (spec === null) throw new Error('bad caps-r');`

## 4. Stalled provider keeps the peer busy forever (HIGH): Node has it
`win/services/sync/brain.js:86-96`: cancel only calls `ac.abort()`; the `for await` over `ctx.provider.stream(...)` ends only when the provider yields or ends, so a provider that ignores the signal never returns. `serve` then never returns, and `index.js:435` (`finally { brainPeers.delete(peerId) }`) never runs, so caps-r reports `busy: true` for ever (index.js:398).
Fix: race the loop against the abort signal, e.g. wrap the iteration in `const work = (async () => { for await ... })();` and `await Promise.race([work, new Promise((res) => ac.signal.addEventListener('abort', res, { once: true }))]);`, then send the single terminal event (`stop` cancelled) once. Keep the `finally` in index.js:435, which then always runs. Add a test with a provider whose `stream` never yields and ignores `signal`: after `brain-cancel`, `brainPeers.size` must be 0.

## Also (Swift review, MED): pairing confirm
Node already makes the responder type the digits back (index.js:507-509, one attempt per window). Swift now matches (typed code, 3 tries, then the window is spent). Node could allow the same 3 tries; not required.
