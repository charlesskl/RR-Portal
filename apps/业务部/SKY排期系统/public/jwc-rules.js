// 预览和导出共用同一套戏服分表规则。一份 PO 里的明细可以分去两张表。
const jwcRules = (() => {
  const clean = value => String(value ?? '').trim();
  function factoryFrom(notes, sku) {
    const entries = [];
    const lines = clean(notes).replace(/\r/g, '')
      .replace(/\bto\s+(?:the\s+)?assigned\s+(?:fty|factory)\s*[(（]([^()（）\n]+)[)）]/ig, 'to $1')
      .replace(/(?:送至|货送|送去|送货到|ship to|deliver to)\s*[:：]?[ \t]*\n/ig,
      s => s.trim() + ' ').split(/[\n;；]/);
    for (const line of lines) {
      const match = line.match(/(?:送货到|货\s*送(?:往|到|至|去)?|送(?:去|往|到|至)|发往|发货至|收货工厂|送货工厂|外厂名称|送厂(?:名称)?|(?:ship(?:ped|ping)?|send|sent|deliver(?:ed|y)?|transfer(?:red)?)\s+(?:directly\s+)?to\b|destination factory)\s*[:：]?\s*(.+)/i);
      if (!match) continue;
      const name = match[1].split(/[,，。；;]|(?:工厂)?地址|联系人|\b(?:address|attn|tel|for assembly|for packing)\b/i)[0]
        .replace(/[.\s]+$/, '').trim();
      if (!name || name.length > 80 || /^(?:待确认|vendor|jazwares\b|tbd\b|外厂$|待定|assigned\b|factory$)/i.test(name)) continue;
      entries.push({name, parts:line.match(/\bCOMP(?=[A-Z0-9/-]*\d)[A-Z0-9/-]+/ig) || []});
    }
    const explicit = entries.filter(e => e.parts.some(part => part.toUpperCase() === sku.toUpperCase()));
    const names = new Set((explicit.length ? explicit : entries.filter(e => !e.parts.length)).map(e => e.name));
    return names.size === 1 ? [...names][0] : '';
  }
  function describe(po, item) {
    const sku = clean(item.partNo);
    const comp = /^COMP/i.test(sku);
    const current = clean(po.internalRef || po.poNumber);
    const original = clean(item.divertedFrom?.sourcePO || item.originalPO);
    const warehouse = !comp && /^JAZ/i.test(current);
    const factory = comp ? clean(item.factory) || factoryFrom(item.remark,sku) || factoryFrom(po.notes,sku) : '';
    const packaging = comp ? '半成品无包装要求' : clean(item.customerPackaging || item.packaging || po.packaging);
    return {comp, warehouse, original, factory, packaging};
  }
  return {describe, factoryFrom};
})();
if (typeof module !== 'undefined') module.exports = jwcRules;
