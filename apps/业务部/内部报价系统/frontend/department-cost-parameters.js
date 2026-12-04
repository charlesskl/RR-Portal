(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DepartmentCostParameters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function evaluate(node, values) {
    if (typeof node === 'number') return node;
    if (node.field) return values[node.field];
    const args = node.args.map(arg => evaluate(arg, values));
    if (node.op === 'add') return args.reduce((a, b) => a + b, 0);
    if (node.op === 'mul') return args.reduce((a, b) => a * b, 1);
    if (node.op === 'max') return Math.max(...args);
    if (node.op === 'ratio') return args[1] > 0 ? args[0] / args[1] : 0;
    return NaN;
  }

  function validate(model, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    if (Object.keys(input).length !== model.fields.length) return null;
    const values = {};
    for (const field of model.fields) {
      const raw = Object.hasOwn(input, field.id) ? input[field.id] : null;
      if (!(typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== ''))) return null;
      const value = Number(raw);
      if (!Number.isFinite(value) || value < (field.min ?? 0) || (field.positive && value === 0)) return null;
      values[field.id] = value;
    }
    const value = evaluate(model.expression, values);
    return Number.isFinite(value) && value >= 0 ? { value, values } : null;
  }

  function substitution(node, values) {
    if (typeof node === 'number') return String(node);
    if (node.field) return String(values[node.field]);
    const args = node.args.map(arg => substitution(arg, values));
    if (node.op === 'max') return `MAX(${args.join(', ')})`;
    if (node.op === 'ratio' && !(evaluate(node.args[1], values) > 0)) return '0（分摊比例合计为 0）';
    return `(${args.join({ add: ' + ', mul: ' × ', ratio: ' ÷ ' }[node.op])})`;
  }
  return { evaluate, validate, substitution };
});
