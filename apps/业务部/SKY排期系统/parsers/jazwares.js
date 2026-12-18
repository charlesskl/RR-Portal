/**
 * JAZWARES PO PDF 解析器
 *
 * PDF 格式特征:
 *   - 顶部有 "Purchase Order" + "PO # :Date :" + "{PO#}{Date}"
 *   - SHIP TO 块，随后是版本 "V{N}" + 客户名 + 国家
 *   - Item 块:
 *       描述(多行)
 *       风格编号(可选, 如 "037-008-1-0003")
 *        {Qty} {Price} {Amount}     ← 数字行
 *       {原PO}(可选, 如 "JAZ283000")
 *        {PCS/CTN}                  ← 装箱数
 *       {ITEM#}                    ← 货号 (SKU)
 */

const COUNTRY_MAP = {
  'USA': '美国', 'US': '美国', 'UNITED STATES': '美国', 'AMERICA': '美国',
  'CANADA': '加拿大',
  'GERMANY': '德国', 'DEUTSCHLAND': '德国',
  'UK': '英国', 'UNITED KINGDOM': '英国', 'ENGLAND': '英国',
  'FRANCE': '法国', 'SPAIN': '西班牙', 'ITALY': '意大利',
  'MEXICO': '墨西哥', 'JAPAN': '日本', 'AUSTRALIA': '澳大利亚',
  'NETHERLANDS': '荷兰', 'BELGIUM': '比利时',
  'BRAZIL': '巴西', 'POLAND': '波兰', 'PORTUGAL': '葡萄牙',
  'CHINA': '中国', 'HONG KONG': '香港', 'JORDAN': '约旦',
  'IRELAND': '爱尔兰', 'SWEDEN': '瑞典', 'NORWAY': '挪威',
  'DENMARK': '丹麦', 'FINLAND': '芬兰', 'AUSTRIA': '奥地利',
};

function detect(text) {
  if (!/purchase order/i.test(text)) return false;
  if (!/jazwares/i.test(text)) return false;
  if (!/royal\s+regent/i.test(text)) return false;
  // PO# 字段位置固定
  return /PO\s*#\s*:.*Date\s*:|Date\s*:.*PO\s*#\s*:/i.test(text);
}

function parse(text, filename) {
  const result = {
    client: 'JAZ',
    poNumber: '',
    poVersion: '',
    poDate: '',
    shipDate: '',
    customerName: '',
    country: '',
    packaging: '',
    notes: '',
    items: [],
    filename,
  };

  const lines = text.split(/\r?\n/);

  // -- 1. PO # + Date --
  // pdf-parse 输出: "PO # :Date :" 下一行 "{PO#}{Date}"
  // e.g., "JAZ28317512/17/2025", "POGE000067022/12/2026", "INT2934913/10/2026"
  // 日期校验月 1-12、日 1-31，避免把 "POGE0000670+22/12/2026" 错拆成 "POGE0000670+22"
  for (let i = 0; i < lines.length - 1; i++) {
    if (/Date\s*:.*PO\s*#\s*:/i.test(lines[i])) {
      const fields = lines[i + 1].trim().match(/^(\d{1,2}\/\d{1,2}\/\d{4})\s*(\S+)$/);
      if (fields) {
        result.poDate = parseDate(fields[1]);
        result.poNumber = fields[2];
      }
      break;
    }
    if (/PO\s*#\s*:.*Date\s*:/i.test(lines[i])) {
      const next = (lines[i + 1] || '').trim();
      const m = next.match(/^(.+?)((?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\/\d{4})$/);
      if (m) {
        result.poNumber = m[1].trim();
        result.poDate = parseDate(m[2]);
      }
      break;
    }
  }

  // -- 2. Version + Customer + Country --
  // V{N} 后紧跟 Customer Name (和 Country，若有)
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^V\d+$/.test(t)) {
      result.poVersion = t;
      let ci = i + 1;
      while (ci < lines.length && lines[ci].trim() === '') ci++;
      if (ci < lines.length) {
        result.customerName = lines[ci].trim();
        let cj = ci + 1;
        while (cj < lines.length && lines[cj].trim() === '') cj++;
        if (cj < lines.length) {
          const next = lines[cj].trim();
          // 不是 "Fty Code." 且长度合理 → 视为国家
          if (/^FOB$/i.test(next)) result.customerName += '\n' + next;
          else if (!/^Fty/i.test(next) && next.length > 0 && next.length < 40 && !/\d{4}/.test(next)) {
            result.country = mapCountry(next);
          }
        }
      }
      break;
    }
  }

  // Customer name 里也可能带 "CANADA" / "US" 等暗示国家
  if (!result.country && result.customerName) {
    const cn = result.customerName.toUpperCase();
    for (const [en, cn2] of Object.entries(COUNTRY_MAP)) {
      if (cn.split(/[^A-Z]+/).includes(en) || cn === en) { result.country = cn2; break; }
    }
    // 兜底：ECOM DOM / DOMESTIC 通常是 US
    if (!result.country && /\b(ECOM\s*DOM|DOMESTIC|\bUS\b|AMZ)/i.test(cn)) result.country = '美国';
  }

  // -- 3. Ship Date (走货期) --
  // "TERMSSHIP DATEINTERNAL REFFOB" 后面一行是日期
  for (let i = 0; i < lines.length - 1; i++) {
    if (/SHIP\s*DATE/i.test(lines[i]) && /TERMS|INTERNAL\s*REF|^\s*SHIP\s*DATE\s*$/i.test(lines[i])) {
      // 在后面 6 行内找日期
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        if (/^(?:ASST|ATTRIBUTES|GLOBAL|PO|ITEM)\b/i.test(lines[j].trim())) break;
        const dm = lines[j].match(/(?:^|\s)(\d{1,2}\/\d{1,2}\/\d{4})(?=\s|$)/);
        if (dm) { result.shipDate = parseDate(dm[1]); break; }
      }
      break;
    }
  }

  // 客PO 取页首 PO #，现PO 取 INTERNAL REF，包括前导零。
  result.customerPO = result.poNumber;
  // pdf-parse 会先输出列标题，再在 ASST 后输出 INTERNAL REF 和港口。
  // 也兼容将标题与值放在一行的 PDF，不能拿下方商品/转单编号代替。
  const port = /(?:Yantian|Shanghai|Ningbo|Shenzhen|HK|Hong\s*Kong)\s*$/i;
  const refIndex = lines.findIndex(l => /INTERNAL\s*REF(?=FOB|\b)/i.test(l));
  const refLines = refIndex < 0 ? [] : lines.slice(refIndex,refIndex + 15).map(l => l.trim()).filter(Boolean);
  const asst = refLines.findIndex(l => /^ASST$/i.test(l));
  const direct = refLines[0]?.match(/INTERNAL\s*REF\s*[:：]\s*([^\s]+)/i);
  const candidate = direct?.[1] || (asst >= 0 ? refLines[asst + 1] : refLines[1]);
  const ref = candidate?.replace(port, '').trim();
  if (ref && /^(?=.*\d)[A-Z0-9._/-]+$/i.test(ref) && !parseDate(ref) &&
      (direct || asst >= 0 || port.test(candidate) || /^INTERNAL\s*REF\s*:?$/i.test(refLines[0]))) {
    result.internalRef = ref;
  }

  // 保留旧版 Re:FOB 的 poNumber 行为；JWC 客PO 始终使用上面的页首原值。
  const isReFOB = /\(Re:FOB\)/i.test(text) || /^FOB\d+/i.test(result.poNumber);
  if (isReFOB && result.internalRef) {
    result.fobNumber = result.poNumber;       // 保留原 FOB 号备查
    result.poNumber = result.internalRef;     // 用 INTERNAL REF 作为 PO 号
  }

  // -- 4. Notes / Packaging (REMARKS 块) --
  const remarksIdx = text.search(/\bREMARKS?\s*[:：]/i);
  if (remarksIdx >= 0) {
    const afterRemarks = text.slice(remarksIdx);
    result.notes = afterRemarks.split(/The Purchase Order will be deemed|USD\s*\n\s*Total|Order Questions/)[0].trim();

    // 包装版本：找 NL PACKAGING 或 NL - LANG 模式
    //   "2) 4L PACKAGING (ENGLISH/FRENCH/SPANISH...)"
    //   "2) INTL. 7L PACKAGING (..."
    //   "2) 3L – ENGLISH/FRENCH/SPANISH"
    let pkgMatch = result.notes.match(/(\d+L)\s+PACKAGING\b/i);
    if (!pkgMatch) pkgMatch = result.notes.match(/\b(\d+L)\s*[-–—]\s*[A-Z]+/i);
    // 排期表历史命名习惯: "7L包装"、"2L包装" 等
    if (!pkgMatch) pkgMatch = result.notes.match(/\bPACKAG(?:ING|E)(?:\s+VERSION)?\s*[:：]\s*(\d+\s*L)\b/i);
    if (pkgMatch) result.packaging = pkgMatch[1].replace(/\s/g,'').toUpperCase() + '包装';
    else if (/\b(?:US|ENGLISH)\s+PACKAGING\b|PACKAG(?:ING|E)\s*[:：]\s*(?:US|ENGLISH)\b/i.test(result.notes)) result.packaging = '美文包装';
  }

  // 有些半成品 PO 将送厂说明另起一行，放在 REMARKS 区外。
  const deliveryNotes = lines.filter(line =>
    /货\s*送|送货到|送去|送至|送往|发货至|收货工厂|送货工厂|(?:deliver(?:y|ed)?|send|sent|ship(?:ped)?)\s+(?:directly\s+)?to\s*[:：]?\s+\S/i.test(line)
    && !/SHIP\s+TO\s+VENDOR|VENDOR\s+SHIP\s+TO/i.test(line)
    && !result.notes.includes(line.trim()));
  if (deliveryNotes.length && /\bCOMP[A-Z0-9/-]+/i.test(text)) {
    result.notes = [result.notes,...deliveryNotes].filter(Boolean).join('\n');
  }

  // -- 5. Items --
  // 数字行: " {qty} {price} {amount}"，price 通常 4 位小数，amount 通常 2 位小数
  const qtyPricePattern = /^\s*([\d,]+)\s+([\d.]+)\s+([\d,]+\.\d{2})\s*$/;
  // 新版把 ATTB、数量、价格、金额、装箱数、货号和行级出货期放在同一行。
  const detail = /(?:^|\s)([\d,]+)\s+(\d+(?:\.\d+)?)\s+([\d,]+\.\d{2})\s+(?:((?:(?=[A-Z0-9._/-]*[A-Z])(?=[A-Z0-9._/-]*\d)[A-Z0-9._/-]+|\d{5,}))\s+)?(?:(\d{1,4})\s+)?([A-Z][A-Z0-9/-]*\d[A-Z0-9/-]*)(?:\s+(\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2})))?\s*$/i;
  const amounts = /(?:^|\s)[\d,]+\s+\d+\.\d+\s+[\d,]+\.\d{2}(?:\s|$)/;
  let previousDetail = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const combined = line.match(detail);
    if (combined) {
      const [, qty, price, total, original, pack, sku, date] = combined;
      const quantity = Number(qty.replace(/,/g, ''));
      const unitPrice = Number(price);
      const amount = Number(total.replace(/,/g, ''));
      // 旧式 COMP 单只有页首 SHIP DATE，行级日期存在时仍以该行日期为准。
      const dueDate = date ? parseDate(date) : result.shipDate;
      if (!dueDate || !Number.isSafeInteger(quantity) || !Number.isFinite(amount) ||
          Math.abs(quantity * unitPrice - amount) > 0.00501) {
        result.error = '请核对 JAZ 明细的出货期、数量与金额';
        break;
      }
      const description = [];
      for (let j = i - 1; j > previousDetail && description.length < 3; j--) {
        const part = lines[j].trim();
        if (/^(?:Date|Ship\s*Date|PO|ASST|GLOBAL|ATTB|TERMS|ITEM)\b/i.test(part) || amounts.test(part)) break;
        if (part) description.unshift(part);
      }
      previousDetail = i;
      if (quantity) result.items.push({
        partNo: sku, description: description.join(' '), quantity, unitPrice, amount,
        cartonPack: Number(pack || 0), dueDate, country: result.country,
        ...(original ? {divertedFrom:{sourcePO:original,qty:quantity}} : {}),
      });
      continue;
    }
    const m = line.match(qtyPricePattern);
    if (!m) {
      if (amounts.test(line)) result.error = '存在未识别的 JAZ 商品行，请核对货号及出货期';
      continue;
    }

    const quantity = parseInt(m[1].replace(/,/g, ''), 10);
    const unitPrice = parseFloat(m[2]);
    const amount = parseFloat(m[3].replace(/,/g, ''));
    if (isNaN(quantity) || isNaN(unitPrice) || isNaN(amount)) continue;
    if (quantity === 0) continue;  // 跳过 0 数量的占位行（常见于被扣完的历史行）

    // 向后找: 原PO (可选) / 装箱数 / 货号
    let idx = i + 1;
    let originalPO = '';
    let cartonPack = 0;
    let partNo = '';

    const skipBlank = () => { while (idx < lines.length && lines[idx].trim() === '') idx++; };

    skipBlank();
    // 原PO: JAZ/POGE/POUK/INT/FOB + 数字
    if (idx < lines.length) {
      const t = lines[idx].trim();
      if (/^(?:JAZ|INT|FOB|PO[A-Z]*)[-._/]?\d{3,}$/i.test(t) ||
          (/^(?=.*\d)[A-Z0-9._/-]{5,}$/i.test(t) && /^\d{1,4}\s*$/m.test(lines.slice(idx+1,idx+3).map(s=>s.trim()).filter(Boolean)[0] || ''))) {
        originalPO = t;
        idx++;
        skipBlank();
      }
    }

    // PCS/CTN (装箱数): 单独一行纯整数
    if (idx < lines.length) {
      const t = lines[idx].trim();
      const nm = t.match(/^(\d{1,4})$/);
      if (nm) {
        cartonPack = parseInt(nm[1], 10);
        idx++;
        skipBlank();
      }
    }

    // ITEM# (货号): 单独一行字母开头的 SKU
    if (idx < lines.length) {
      const t = lines[idx].trim();
      const skuM = t.match(/^([A-Z][A-Z0-9]*\d[A-Z0-9/-]*)$/);
      if (skuM) partNo = skuM[1];
    }

    // 向前找描述（越过 style ref，遇到 header 关键词就停）
    const descLines = [];
    for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
      const pj = lines[j].trim();
      if (!pj) continue;
      // 跳过 style ref
      if (/^\d{3}-\d{3}-\d+-?\d*$/.test(pj)) continue;
      // 遇到 header 关键词就停（"GLOBAL", "PO", "ATTRIBUTES", "ASST", "TERMS", "FOB" 等都不是描述）
      if (/^(GLOBAL|PO|ATTRIBUTES|ASST|TERMS|FOB|YANTIAN)$/i.test(pj)) break;
      // 上一个 item 的 qty 行
      if (qtyPricePattern.test(lines[j])) break;
      // 上一个 item 的 SKU
      if (/^[A-Z][A-Z0-9]*\d+$/.test(pj) && pj.length < 20) break;
      descLines.unshift(pj);
      if (descLines.length >= 3) break;
    }
    const description = descLines.join(' ').trim();

    if (partNo) {
      const item = {
        partNo,
        description,
        quantity,
        unitPrice,
        amount,
        cartonPack: cartonPack || 0,
        dueDate: result.shipDate,
        country: result.country,
      };
      if (originalPO) {
        // 原PO → 转单 (本 PO 接收了其他 PO 转来的数量)
        item.divertedFrom = { sourcePO: originalPO, qty: quantity };
      }
      result.items.push(item);
    } else result.error = '存在未识别的 JAZ 商品行，请核对货号';
  }

  if (previousDetail >= 0) {
    const dates = new Set(result.items.map(item => item.dueDate));
    result.shipDate = dates.size === 1 ? result.items[0]?.dueDate : '';
    const total = text.match(/(?:USD\s+Total|Total\s+USD)\s*\$?([\d,]+\.\d{2})\b/i);
    // 只计金额栏独立的 MOQ 行，不把 REMARKS 中历次修订的金额再加一次。
    const feeLines = [...text.matchAll(/^[ \t]*MOQ(?:[ \t]+FEE)?[ \t]*[:：][ \t]*\$?([\d,]+\.\d{2})[ \t]*\r?$/gim)];
    const feeCents = feeLines.reduce((sum,m) => sum + Math.round(Number(m[1].replace(/,/g,''))*100),0);
    if (feeCents) result.moqFee = feeCents / 100;
    const cents = result.items.reduce((sum, item) => sum + Math.round(item.amount * 100), feeCents);
    if (total && cents !== Math.round(Number(total[1].replace(/,/g, '')) * 100)) {
      result.error ||= 'JAZ 明细金额与订单合计不一致，请核对是否漏行';
    }
  }
  if (!result.items.length) result.error ||= '没有识别到 JAZ 商品明细，请核对 PDF';
  if (result.error) result.items = [];
  return result;
}

function parseDate(s) {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return '';
  const year = m[3].length === 2 ? '20' + m[3] : m[3];
  const iso = [year, m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-');
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : '';
}

function mapCountry(s) {
  if (!s) return '';
  const upper = s.trim().toUpperCase();
  if (COUNTRY_MAP[upper]) return COUNTRY_MAP[upper];
  for (const [en, cn] of Object.entries(COUNTRY_MAP)) {
    if (upper.includes(en)) return cn;
  }
  return s.trim();
}

module.exports = { detect, parse };
