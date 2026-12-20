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
      return jsonError('تعذر قراءة ملف Excel', 400);
    }

    const csvText = await file.text();
    const lines = csvText.split('\n').filter(l => l.trim().length > 0);

    if (lines.length < 2) {
      return jsonError('الملف فارغ', 400);
    }

    // 3. تحليل رأس الجدول، مع قبول رمز المنتج وأسماء الأعمدة العربية والإنجليزية
    const headers = parseCSVLine(lines[0].replace(/^\uFEFF/, '').trim()).map(normalizeHeader);

    let idIdx = headers.findIndex(h => ['id', 'code', 'sku', 'رمز المنتج'].includes(h));

    const stockIdx = findHeader(headers, ['stock', 'المخزون', 'الكمية']);
    const nameIdx = findHeader(headers, ['name', 'الاسم', 'اسم المنتج']);
    const priceIdx = findHeader(headers, ['price', 'السعر']);
    const brandIdx = findHeader(headers, ['brand', 'الماركة', 'العلامة التجارية']);
    const catIdx = findHeader(headers, ['category', 'التصنيف', 'الفئة', 'القسم']);
    const descIdx = findHeader(headers, ['description', 'الوصف', 'وصف المنتج']);

    if (idIdx === -1) {
      return jsonError('الملف يجب أن يحتوي على عمود رمز المنتج', 400);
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

      const productId = rawId;
      const numericId = /^\d+$/.test(rawId) ? parseInt(rawId, 10) : null;
      let existing = null;

      if (numericId !== null && productsById.has(numericId)) {
        existing = productsById.get(numericId);
      } else if (productsByTextId.has(rawId)) {
        existing = productsByTextId.get(rawId);
      }

      const hasStock = hasCell(cols, stockIdx);
      const hasName = hasCell(cols, nameIdx);
      const hasPrice = hasCell(cols, priceIdx);
      const hasBrand = hasCell(cols, brandIdx);
      const hasCat = hasCell(cols, catIdx);
      const hasDesc = hasCell(cols, descIdx);

      const parsedStock = hasStock ? parseInt(cols[stockIdx].trim(), 10) : null;
      const parsedPrice = hasPrice ? parseFloat(cols[priceIdx].trim()) : null;

      // الحقول الفارغة أو الغائبة لا تغيّر بيانات المنتج.
      const updates = [];
      const values = [];
      const addUpdate = (column, present, value, valid = true) => {
        if (present && valid) { updates.push(`${column} = ?`); values.push(value); }
      };
      addUpdate('name', hasName, cols[nameIdx]?.trim());
      addUpdate('brand', hasBrand, cols[brandIdx]?.trim());
      addUpdate('category', hasCat, cols[catIdx]?.trim());
      addUpdate('price', hasPrice, parsedPrice, Number.isFinite(parsedPrice));
      addUpdate('stock', hasStock, parsedStock, Number.isInteger(parsedStock) && parsedStock >= 0);
      addUpdate('description', hasDesc, cols[descIdx]?.trim());
      if (existing) {
        if (!updates.length) { skipped++; continue; }
        values.push(existing.id);
        stmts.push(env.DB.prepare(`UPDATE products SET ${updates.join(', ')} WHERE id = ?`).bind(...values));
        updated++;
      } else {
        // إضافة منتج جديد تتطلب الاسم والسعر والمخزون الصالحين.
        if (!hasName || !hasPrice || !hasStock || !Number.isFinite(parsedPrice) || parsedPrice < 0 || !Number.isInteger(parsedStock) || parsedStock < 0) {
          skipped++;
          continue;
        }
        stmts.push(env.DB.prepare(
          'INSERT INTO products (id, name, brand, category, price, stock, description, image_url, is_hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)'
        ).bind(
          productId,
          cols[nameIdx].trim(),
          hasBrand ? cols[brandIdx].trim() : '',
          hasCat ? cols[catIdx].trim() : '',
          parsedPrice,
          parsedStock,
          hasDesc ? cols[descIdx].trim() : '',
          ''
        ));
        added++;
      }
    }

    if (stmts.length > 0) {
      await env.DB.batch(stmts);
    }

    return new Response(
      JSON.stringify({
        ok: true,
        updated,
        added,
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

function normalizeHeader(value) {
  return String(value || '').replace(/^\uFEFF/, '').trim().toLowerCase();
}

function findHeader(headers, names) {
  return headers.findIndex(header => names.includes(header));
}

function hasCell(columns, index) {
  return index >= 0 && columns[index] !== undefined && String(columns[index]).trim() !== '';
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
