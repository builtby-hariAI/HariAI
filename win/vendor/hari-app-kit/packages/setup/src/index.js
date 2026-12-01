// Built by Hari - MIT License
'use strict';
// @builtbyhari/setup public API.
const profile = require('./profile');
const { validate, assertValid } = require('./validate');
const { migrate } = require('./migrate');
const { decide, localModelCapable } = require('./decide');
const { detectConflicts } = require('./conflicts');
const { exportSetup, importSetup, ImportError } = require('./portable');
const { saveProfile, loadProfile } = require('./store');
const wizard = require('./wizard');

module.exports = {
  ...profile, validate, assertValid, migrate, decide, localModelCapable, detectConflicts,
  exportSetup, importSetup, ImportError, saveProfile, loadProfile, wizard,
};
