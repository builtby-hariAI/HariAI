// Built by Hari - MIT License
'use strict';
/**
 * JSON Schema-lite validator for tool inputs.
 * Supports: type (object|string|number|integer|boolean|array), required, properties,
 * additionalProperties (default false), enum, minLength, maxLength, minimum, maximum, items, maxItems.
 * @param {object} schema
 * @param {any} value
 * @returns {{ok: boolean, errors: string[]}}
 */
function validate(schema, value, path = 'args') {
  const errors = [];
  const t = schema.type;
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (t === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) errors.push(`${path} must be an integer`);
  } else if (t && kind !== t) {
    errors.push(`${path} must be ${t}`);
  }
  if (errors.length) return { ok: false, errors };
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} must be one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) errors.push(`${path} is too short`);
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path} is too long`);
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) errors.push(`${path} must be >= ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errors.push(`${path} must be <= ${schema.maximum}`);
  }
  if (t === 'array') {
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path} has too many items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`).errors));
  }
  if (t === 'object') {
    const props = schema.properties || {};
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${path}.${k} is required`);
    for (const k of Object.keys(value)) {
      if (props[k]) errors.push(...validate(props[k], value[k], `${path}.${k}`).errors);
      else if (schema.additionalProperties !== true) errors.push(`${path}.${k} is not allowed`);
    }
  }
  return { ok: errors.length === 0, errors };
}
module.exports = { validate };
