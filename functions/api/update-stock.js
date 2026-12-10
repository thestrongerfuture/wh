export async function onRequestPost(context) {
  const { env, request } = context;

  try {
    // 1. التحقق من كلمة المرور
    const authHeader = request.headers.get('X-Admin-Password') || '';
    const passRow = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'admin_password'"
    ).first();
    const correctPass = passRow ? passRow.value : '';

    if (!correctPass || authHeader !== correctPass) {
      return jsonError('كلمة المرور غير صحيحة', 401);
    }

    // 2. استقبال الملف والتحقق من صيغته
    const formData = await request.formData();
    const file = formData.get('file');

    if (!file || !file.name.toLowerCase().endsWith('.csv')) {
      return jsonError('يرجى إرسال ملف بصيغة CSV', 400);
    }

    const csvText = await file.text();
    const lines = csvText.split('\n').filter(l => l.trim().length > 0);

    if (lines.length < 2) {
      return jsonError('الملف فارغ', 400);
    }

    // 3. تحليل رأس الجدول (ندعم id أو code أو sku كمعرّف للصنف)
    const headers = parseCSVLine(lines[0].trim()).map(h => h.trim().toLowerCase());

    let idIdx = headers.indexOf('id');
    if (idIdx === -1) idIdx = headers.indexOf('code');
    if (idIdx === -1) idIdx = headers.indexOf('sku');

    const stockIdx = headers.indexOf('stock');
    const nameIdx = headers.indexOf('name');
    const priceIdx = headers.indexOf('price');
    const brandIdx = headers.indexOf('brand');
    const catIdx = headers.indexOf('category');
    const descIdx = headers.indexOf('description');

    if (idIdx === -1) {
      return jsonError('الملف يجب أن يحتوي على عمود المعرّف: id أو code', 400);
    }

    // 4. جلب المنتجات الحالية مرة واحدة لتجنب كثرة الطلبات داخل الحلقة
    const existingRows = await env.DB.prepare('SELECT * FROM products').all();
    const productsById = new Map();
    const productsByTextId = new Map();

    for (const row of (existingRows.results || [])) {
      productsById.set(row.id, row);
      productsByTextId.set(String(row.id).trim(), row);
    }

    const stmts = [];
    let added = 0;
    let updated = 0;
    let skipped = 0;

    for (let i = 1; i < lines.length; i++) {
      const cols = parseCSVLine(lines[i].trim());
      if (cols.length <= idIdx) {
        skipped++;
        continue;
      }

      const rawId = cols[idIdx] ? cols[idIdx].trim() : '';
      if (!rawId) {
        skipped++;
        continue;
      }

      const numericId = /^\d+$/.test(rawId) ? parseInt(rawId, 10) : null;
      let existing = null;

      if (numericId !== null && productsById.has(numericId)) {
        existing = productsById.get(numericId);
      } else if (productsByTextId.has(rawId)) {
        existing = productsByTextId.get(rawId);
      }

      const hasStock = stockIdx !== -1 && cols[stockIdx] !== undefined && cols[stockIdx].trim() !== '';
      const hasName = nameIdx !== -1 && cols[nameIdx] !== undefined && cols[nameIdx].trim() !== '';
      const hasPrice = priceIdx !== -1 && cols[priceIdx] !== undefined && cols[priceIdx].trim() !== '';
      const hasBrand = brandIdx !== -1 && cols[brandIdx] !== undefined && cols[brandIdx].trim() !== '';
      const hasCat = catIdx !== -1 && cols[catIdx] !== undefined && cols[catIdx].trim() !== '';
      const hasDesc = descIdx !== -1 && cols[descIdx] !== undefined && cols[descIdx].trim() !== '';

      const parsedStock = hasStock ? parseInt(cols[stockIdx].trim(), 10) : null;
      const parsedPrice = hasPrice ? parseFloat(cols[priceIdx].trim()) : null;

      if (existing) {
        const nextName = hasName ? cols[nameIdx].trim() : existing.name;
        const nextBrand = hasBrand ? cols[brandIdx].trim() : existing.brand;
        const nextCategory = hasCat ? cols[catIdx].trim() : existing.category;
        const nextPrice = hasPrice && !isNaN(parsedPrice) ? parsedPrice : existing.price;
        const nextStock = hasStock && !isNaN(parsedStock) ? parsedStock : existing.stock;
        const nextDescription = hasDesc ? cols[descIdx].trim() : existing.description;

        stmts.push(
          env.DB.prepare(
            'UPDATE products SET name = ?, brand = ?, category = ?, price = ?, stock = ?, description = ? WHERE id = ?'
          ).bind(nextName, nextBrand, nextCategory, nextPrice, nextStock, nextDescription, existing.id)
        );
        updated++;
      } else {
        if (!hasName) {
          skipped++;
          continue;
        }

        const insertId = numericId !== null ? numericId : rawId;
        const nextName = cols[nameIdx].trim();
        const nextBrand = hasBrand ? cols[brandIdx].trim() : '';
        const nextCategory = hasCat ? cols[catIdx].trim() : '';
        const nextPrice = hasPrice && !isNaN(parsedPrice) ? parsedPrice : 0;
        const nextStock = hasStock && !isNaN(parsedStock) ? parsedStock : 0;
        const nextDescription = hasDesc ? cols[descIdx].trim() : '';

        stmts.push(
          env.DB.prepare(
            'INSERT INTO products (id, name, brand, category, price, stock, description) VALUES (?, ?, ?, ?, ?, ?, ?)'
          ).bind(insertId, nextName, nextBrand, nextCategory, nextPrice, nextStock, nextDescription)
        );
        added++;
      }
    }

    if (stmts.length > 0) {
      await env.DB.batch(stmts);
    }

    return new Response(
      JSON.stringify({
        ok: true,
        added,
        updated,
        skipped,
        total: lines.length - 1
      }),
      {
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }
    );
  } catch (err) {
    return jsonError('خطأ: ' + err.message, 500);
  }
}

function parseCSVLine(line) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

function jsonError(msg, status = 400) {
  return new Response(
    JSON.stringify({ ok: false, error: msg }),
    {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    }
  );
}