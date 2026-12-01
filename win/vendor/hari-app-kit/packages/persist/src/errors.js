// Built by Hari - MIT License
'use strict';
// Typed errors. Catch by class or switch on err.code.
class PersistError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'PersistError';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}
const mk = (name, code) => class extends PersistError {
  constructor(message, extra) { super(code, message, extra); this.name = name; }
};
module.exports = {
  PersistError,
  NotFoundError: mk('NotFoundError', 'E_NOT_FOUND'), // neither the file nor its .bak exists
  CorruptError: mk('CorruptError', 'E_CORRUPT'),     // file and .bak both unreadable/invalid (err.causes = {main, backup})
  LockedError: mk('LockedError', 'E_LOCKED'),        // another live writer holds the lock (err.holder)
  IoError: mk('IoError', 'E_IO'),                    // the file exists but could not be read (EBUSY/EACCES after retries): not corruption
  WriteError: mk('WriteError', 'E_WRITE'),           // write/rename failed even after Windows retries
  SealError: mk('SealError', 'E_SEAL'),              // encryption hook failed or is not a valid sealer
};
