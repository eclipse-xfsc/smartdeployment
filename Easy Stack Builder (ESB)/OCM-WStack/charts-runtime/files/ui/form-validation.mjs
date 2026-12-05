// SPDX-License-Identifier: Apache-2.0
// Stable field IDs associate local validation feedback with its visible control.
export const invalidField = (code, ...fields) => Object.assign(new Error(code), {fields});

export function validateValidity(from, until, fromField, untilField, now = Date.now()) {
  if (!Number.isFinite(from)) throw invalidField('INVALID_VALIDITY_PERIOD', fromField);
  if (!Number.isFinite(until) || until <= from || until <= now)
    throw invalidField('INVALID_VALIDITY_PERIOD', untilField);
}
