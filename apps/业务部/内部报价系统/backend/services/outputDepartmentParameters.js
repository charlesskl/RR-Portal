'use strict';

const { ensureExplicitProductGroups, productGroups } = require('./productMix');
const number = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const add = (...args) => ({ op: 'add', args });
const mul = (...args) => ({ op: 'mul', args });
const ratio = (a, b) => ({ op: 'ratio', args: [a, b] });

function builder(department, description) {
  const fields = [];
  const paths = new Map();
  return {
    field(path, label, group, value, options = {}) {
      const key = JSON.stringify(path);
      if (paths.has(key)) return paths.get(key);
      const id = `p${fields.length}`;
      fields.push({ id, path, label, group, value: number(value), ...options });
      const ref = { field: id };
      paths.set(key, ref);
      return ref;
    },
    model(expression) {
      return fields.length ? { kind: 'source-parameters', department, description, fields, expression } : null;
    },
  };
}

function assemblyParameters(assembly, quote, table, index) {
  const row = assembly[table]?.[index];
  if (!row) return null;
  const b = builder('assembly', /step_groups$/.test(table)
    ? '人工基价 × 工序人数合计 × 班组数 ÷ 日产量；混装工序再按用量比例分摊。'
    : '用量 × 人工单价（HKD/件）。');
  const group = row.product || row.name || (table.startsWith('packaging') ? '包装' : '组装');
  const field = (key, label, value = row[key], options) => b.field([table, index, key], label, group, value, options);
  if (!/step_groups$/.test(table)) {
    return b.model(mul(field('qty', '用量'), field('unit_price', '人工单价 HKD')));
  }
  const base = b.field(['assembly_base_rate'], '人工基价 HKD/人/天', '人工基价',
    assembly.assembly_base_rate ?? (quote.factory_code === 'heyuan' ? 260 : 310));
  const people = add(...(row.steps || []).map((step, stepIndex) => b.field(
    [table, index, 'steps', stepIndex, 'count'], `${step.name || step.process || `工序 ${stepIndex + 1}`} 人数`,
    group, step.count)));
  const team = field('team', '班组数', number(row.team, 1) || 1, { positive: true });
  const quantity = field('qty', '日产量', Math.max(number(row.qty), 1), { min: 1 });
  let factor = 1;
  if (row.cost_mode === 'average') {
    const usages = assembly[table].map((item, i) => item.cost_mode === 'average'
      ? b.field([table, i, 'usage'], `${item.product || `工序组 ${i + 1}`} 分摊用量`, '混装分摊', item.usage ?? 1) : null);
    factor = ratio(usages[index], add(...usages.filter(Boolean)));
  }
  return b.model(mul(ratio(mul(base, people, team), quantity), factor));
}

const PAINT_PROCESSES = {
  clamp: '夹模', pad: '移印', roast: '炒货', spray: '散枪', edge: '边模', color: '油色',
  dip: '浸油', oil: '抹油', pp_water: '擦PP水', uv: 'UV', heat_transfer: '热转印', roller: '滚印', hot_stamp: '烫印',
};

function paintingParameters(painting, component) {
  const table = painting.painting_items ? 'painting_items' : 'second_proc';
  // Group inference only affects this calculation model; preview never writes source data.
  const rows = structuredClone(painting[table] || []);
  ensureExplicitProductGroups(rows);
  const share = component === 'painting_labor' ? 0.7 : 0.3;
  const b = builder('painting', `工序数量 × 工序单价（HKD），按产品分摊后，人工占 70%、油漆占 30%；修改后两项同步重算。`);
  const amounts = rows.map((row, index) => {
    const group = `${row.product_group_name ? row.product_group_name + ' / ' : ''}${row.name || `喷油明细 ${index + 1}`}`;
    const field = (key, label) => b.field([table, index, key], label, group, row[key],
      Object.hasOwn(row, `${key}_raw`) ? { rawPath: [table, index, `${key}_raw`] } : {});
    if (row.price !== undefined) return mul(field('qty', '数量'), field('price', '单价 HKD'));
    return add(...Object.entries(PAINT_PROCESSES).filter(([key]) =>
      Object.hasOwn(row, `${key}_qty`) || Object.hasOwn(row, `${key}_unit`)
    ).map(([key, label]) => mul(field(`${key}_qty`, `${label} 数量`), field(`${key}_unit`, `${label} 单价 HKD`))));
  });
  const groups = productGroups(painting, rows);
  let total = add(...amounts);
  if (groups.length > 1) {
    const ratios = new Map(groups.filter(g => !g.direct).map(g => [g.key,
      b.field(['product_mix_ratios', g.key], `${g.name} 混装比例`, '产品分摊', g.ratio)]));
    const denominator = add(...ratios.values());
    total = add(...groups.map(g => {
      const subtotal = add(...g.rows.map(item => amounts[item.index]));
      return g.direct ? subtotal : ratio(mul(subtotal, ratios.get(g.key)), denominator);
    }));
  }
  return b.model(mul(total, share));
}

module.exports = { assemblyParameters, paintingParameters };
