// Standalone restaurant operations. Cloud-mode restaurant data stays on the
// existing /api/pos-restaurant routes; this module is only used by the local
// SQLite path and by LAN clients forwarded to the host.
use crate::db;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

fn required_i64(value: &Value, key: &str) -> Result<i64, String> {
    value.get(key).and_then(Value::as_i64)
        .filter(|n| *n > 0)
        .ok_or_else(|| format!("{} غير صالح", key))
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::trim)
        .filter(|s| !s.is_empty()).map(ToOwned::to_owned)
}

fn record(conn: &Connection, kind: &str, id: i64) -> Result<Option<Value>, String> {
    let raw: Option<String> = conn.query_row(
        "SELECT payload_json FROM restaurant_records WHERE kind=?1 AND id=?2",
        params![kind, id],
        |row| row.get(0),
    ).optional().map_err(|e| e.to_string())?;
    raw.map(|s| serde_json::from_str(&s).map_err(|e| e.to_string())).transpose()
}

fn write_record(conn: &Connection, kind: &str, id: i64, mut row: Value) -> Result<Value, String> {
    let object = row.as_object_mut().ok_or("بيانات المطعم غير صالحة")?;
    object.insert("id".into(), json!(id));
    object.insert("updatedAt".into(), json!(now_iso()));
    let branch_id = row.get("branchId").and_then(Value::as_i64);
    let encoded = serde_json::to_string(&row).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO restaurant_records(kind,id,branch_id,payload_json,updated_at)
         VALUES(?1,?2,?3,?4,CURRENT_TIMESTAMP)
         ON CONFLICT(kind,id) DO UPDATE SET
           branch_id=excluded.branch_id,payload_json=excluded.payload_json,updated_at=CURRENT_TIMESTAMP",
        params![kind, id, branch_id, encoded],
    ).map_err(|e| e.to_string())?;
    Ok(row)
}

fn allocate_id(conn: &Connection, kind: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COALESCE(MAX(id),0)+1 FROM restaurant_records WHERE kind=?1",
        [kind],
        |row| row.get(0),
    ).map_err(|e| e.to_string())
}

fn list_records(conn: &Connection, kind: &str, branch_id: Option<i64>) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(
        "SELECT payload_json FROM restaurant_records
         WHERE kind=?1 AND (?2 IS NULL OR branch_id=?2 OR branch_id IS NULL)
         ORDER BY id",
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![kind, branch_id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.map(|raw| {
        let raw = raw.map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).map_err(|e| e.to_string())
    }).collect()
}

fn item_snapshot(conn: &Connection, item_id: i64) -> Result<Value, String> {
    crate::items::ensure_schema(conn).map_err(|e| e.to_string())?;
    let raw: Option<(String, Option<String>, f64, f64, f64, Option<String>)> = conn.query_row(
        "SELECT name_ar,name_en,sale_price,vat_rate,cost_price,metadata_json
         FROM items_local WHERE id=?1",
        [item_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    ).optional().map_err(|e| e.to_string())?;
    let (name_ar, name_en, sale_price, vat_rate, cost_price, metadata) =
        raw.ok_or("اربط صنف القائمة بصنف موجود في دليل الأصناف أولاً")?;
    let metadata: Value = metadata.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| json!({}));
    let nature = metadata.get("nature").and_then(Value::as_str).unwrap_or("stock");
    if !["stock", "service"].contains(&nature) {
        return Err("لا يمكن ربط هذا النوع من الأصناف بقائمة المطعم".into());
    }
    Ok(json!({
        "id": item_id,
        "nameAr": name_ar,
        "nameEn": name_en,
        "salePrice": sale_price,
        "vatRate": vat_rate,
        "costPrice": cost_price,
        "nature": nature
    }))
}

fn validate_master_kind(kind: &str) -> Result<(), String> {
    if ["table", "category", "menuItem", "station", "reservation", "posGroup", "posSubgroup"].contains(&kind) {
        Ok(())
    } else {
        Err("نوع سجل المطعم غير مسموح".into())
    }
}

fn save_master(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let kind = text(payload, "kind").ok_or("حدد نوع السجل")?;
    validate_master_kind(&kind)?;
    let mut row = payload.get("row").cloned().ok_or("بيانات السجل مطلوبة")?;
    let id = row.get("id").and_then(Value::as_i64).filter(|id| *id > 0)
        .unwrap_or(allocate_id(&tx, &kind)?);
    if kind == "table" {
        let branch_id = required_i64(&row, "branchId")?;
        let code = text(&row, "code").ok_or("أدخل كود الطاولة واسمها بالعربية")?;
        if text(&row, "nameAr").is_none() {
            return Err("أدخل كود الطاولة واسمها بالعربية".into());
        }
        if list_records(&tx, "table", Some(branch_id))?.iter().any(|other|
            other.get("id").and_then(Value::as_i64) != Some(id) &&
            other.get("code").and_then(Value::as_str) == Some(code.as_str())
        ) { return Err("كود الطاولة مستخدم بالفعل في هذا الفرع".into()); }
        if record(&tx, "table", id)?.is_none() {
            row["status"] = json!("free");
            row["currentOrderId"] = Value::Null;
        }
    }
    if kind == "category" && (text(&row, "code").is_none() || text(&row, "nameAr").is_none()) {
        return Err("أدخل كود القسم واسمه بالعربية".into());
    }
    if ["posGroup", "posSubgroup"].contains(&kind.as_str()) {
        let code = text(&row, "code").ok_or("كود مجموعة العرض مطلوب")?;
        if text(&row, "nameAr").is_none() {
            return Err("اسم مجموعة العرض بالعربية مطلوب".into());
        }
        if list_records(&tx, &kind, None)?.iter().any(|other|
            other.get("id").and_then(Value::as_i64) != Some(id) &&
            other.get("code").and_then(Value::as_str) == Some(code.as_str())
        ) {
            return Err("كود مجموعة العرض مستخدم بالفعل".into());
        }
        if kind == "posSubgroup" {
            let parent_id = required_i64(&row, "parentPosGroupId")?;
            if record(&tx, "posGroup", parent_id)?.is_none() {
                return Err("مجموعة العرض الرئيسية غير موجودة".into());
            }
        }
        if row.get("isActive").is_none() {
            row["isActive"] = json!(true);
        }
    }
    if kind == "category" || kind == "menuItem" {
        if let Some(code) = text(&row, "code") {
            if list_records(&tx, &kind, None)?.iter().any(|other|
                other.get("id").and_then(Value::as_i64) != Some(id) &&
                other.get("code").and_then(Value::as_str) == Some(code.as_str())
            ) { return Err("الكود مستخدم بالفعل".into()); }
        }
    }
    if kind == "station" {
        let key = text(&row, "stationKey").ok_or("مفتاح محطة المطبخ مطلوب")?;
        if list_records(&tx, "station", None)?.iter().any(|other|
            other.get("id").and_then(Value::as_i64) != Some(id) &&
            other.get("stationKey").and_then(Value::as_str) == Some(key.as_str())
        ) { return Err("مفتاح محطة المطبخ مستخدم بالفعل".into()); }
    }
    if kind == "menuItem" {
        let linked = required_i64(&row, "itemId")?;
        let _ = item_snapshot(&tx, linked)?;
        required_i64(&row, "categoryId")?;
        let price = row.get("price").and_then(Value::as_f64).unwrap_or(-1.0);
        if !price.is_finite() || price < 0.0 { return Err("سعر القائمة غير صالح".into()); }
    }
    if kind == "reservation" {
        required_i64(&row, "branchId")?;
        if text(&row, "customerName").is_none() { return Err("أدخل اسم العميل".into()); }
        if !row.get("guestCount").and_then(Value::as_i64).is_some_and(|n| (1..=100).contains(&n)) {
            return Err("عدد الضيوف غير صالح".into());
        }
        if row.get("status").is_none() { row["status"] = json!("booked"); }
    }
    let saved = write_record(&tx, &kind, id, row)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(saved)
}

fn update_table_order(conn: &Connection, table_id: i64, order_id: Option<i64>) -> Result<(), String> {
    let mut table = record(conn, "table", table_id)?.ok_or("الطاولة غير موجودة")?;
    table["currentOrderId"] = order_id.map_or(Value::Null, |id| json!(id));
    table["status"] = json!(if order_id.is_some() { "occupied" } else { "free" });
    let _ = write_record(conn, "table", table_id, table)?;
    Ok(())
}

fn create_order(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let branch_id = required_i64(payload, "branchId")?;
    let channel = text(payload, "channel").unwrap_or_else(|| "dine_in".into());
    if !["dine_in", "takeaway", "delivery"].contains(&channel.as_str()) {
        return Err("قناة الطلب غير صالحة".into());
    }
    let table_id = payload.get("tableId").and_then(Value::as_i64);
    if channel == "dine_in" && table_id.is_none() { return Err("اختر طاولة لطلب الصالة".into()); }
    if channel != "dine_in" && table_id.is_some() { return Err("لا تربط طاولة بطلب سفري أو توصيل".into()); }
    if channel == "delivery" && (text(payload, "customerName").is_none() ||
        text(payload, "customerPhone").is_none() ||
        text(payload, "deliveryAddress").map_or(true, |s| s.len() < 4)) {
        return Err("أدخل اسم العميل ورقم الهاتف وعنوان التوصيل".into());
    }
    if let Some(tid) = table_id {
        let table = record(&tx, "table", tid)?.ok_or("الطاولة غير موجودة")?;
        if table.get("branchId").and_then(Value::as_i64) != Some(branch_id) {
            return Err("الطاولة لا تتبع الفرع المحدد".into());
        }
        if table.get("status").and_then(Value::as_str) != Some("free") ||
            table.get("currentOrderId").and_then(Value::as_i64).is_some() {
            return Err("الطاولة مرتبطة بطلب قائم".into());
        }
    }
    let id = allocate_id(&tx, "order")?;
    let order_no = format!("R-{}-{:04}", Utc::now().format("%y%m%d"), id);
    let mut row = json!({
        "branchId": branch_id, "orderNumber": order_no, "channel": channel,
        "tableId": table_id, "customerName": text(payload, "customerName"),
        "customerPhone": text(payload, "customerPhone"),
        "deliveryAddress": text(payload, "deliveryAddress"),
        "guestCount": payload.get("guestCount").and_then(Value::as_i64).unwrap_or(1).clamp(1,100),
        "notes": text(payload, "notes"), "status": "open", "items": [],
        "subtotal": 0.0, "vatAmount": 0.0, "total": 0.0,
        "createdAt": now_iso(), "sentAt": Value::Null, "salesInvoiceId": Value::Null
    });
    let result = write_record(&tx, "order", id, row.take()).map_err(|e| e.to_string())?;
    if let Some(tid) = table_id { update_table_order(&tx, tid, Some(id))?; }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn find_menu_item(conn: &Connection, id: i64) -> Result<Value, String> {
    record(conn, "menuItem", id)?.filter(|v| v.get("isActive").and_then(Value::as_bool) != Some(false))
        .ok_or_else(|| "صنف القائمة غير موجود أو غير مفعّل".into())
}

fn selected_modifiers(menu: &Value, selections: &Value) -> Result<Vec<Value>, String> {
    let groups = menu.get("modifierGroups").and_then(Value::as_array).cloned().unwrap_or_default();
    let requested = selections.as_array().cloned().unwrap_or_default();
    let mut selected = Vec::new();
    for group in groups {
        let group_id = group.get("id").map(|v| v.to_string()).unwrap_or_default().trim_matches('"').to_string();
        let request = requested.iter().find(|v| v.get("groupId").and_then(Value::as_str) == Some(group_id.as_str()));
        let options = request.and_then(|v| v.get("optionIds")).and_then(Value::as_array).cloned().unwrap_or_default();
        let min = group.get("minSelections").and_then(Value::as_i64).unwrap_or(0).max(0) as usize;
        let max = group.get("maxSelections").and_then(Value::as_i64).unwrap_or(1).max(1) as usize;
        if options.len() < min || options.len() > max { return Err("راجع اختيارات الإضافات المطلوبة".into()); }
        let available = group.get("options").and_then(Value::as_array).cloned().unwrap_or_default();
        for option_id in options {
            let option_id = option_id.as_str().map(ToOwned::to_owned)
                .or_else(|| option_id.as_i64().map(|n| n.to_string())).unwrap_or_default();
            let option = available.iter().find(|v| {
                v.get("id").and_then(Value::as_str) == Some(option_id.as_str()) ||
                v.get("id").and_then(Value::as_i64).map(|n| n.to_string()).as_deref() == Some(option_id.as_str())
            }).ok_or("إحدى الإضافات لم تعد متاحة")?;
            let option_price = option.get("price").and_then(Value::as_f64)
                .or_else(|| option.get("priceDelta").and_then(Value::as_f64)).unwrap_or(0.0);
            selected.push(json!({
                "groupId": group_id,
                "group": group.get("nameAr").or_else(|| group.get("nameEn")).cloned().unwrap_or(Value::Null),
                "optionId": option_id,
                "option": option.get("nameAr").or_else(|| option.get("nameEn")).cloned().unwrap_or(Value::Null),
                "price": option_price,
                "itemId": option.get("itemId").cloned().unwrap_or(Value::Null),
                "itemType": option.get("itemType").cloned().unwrap_or(Value::Null),
                "vatRate": option.get("vatRate").cloned().unwrap_or(Value::Null),
                "vatIncluded": option.get("vatIncluded").cloned().unwrap_or(Value::Null),
                "consumptionQtyPerSelection": option.get("consumptionQtyPerSelection").cloned().unwrap_or(Value::Null)
            }));
        }
    }
    Ok(selected)
}

fn recalc_order(order: &mut Value) {
    let mut subtotal = 0.0;
    let mut vat = 0.0;
    let mut total = 0.0;
    let mut items = order.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    for line in &mut items {
        if line.get("status").and_then(Value::as_str) == Some("cancelled") {
            line["total"] = json!(0.0);
            continue;
        }
        let qty = line.get("qty").and_then(Value::as_f64).unwrap_or(0.0);
        let price = line.get("price").and_then(Value::as_f64).unwrap_or(0.0);
        let rate = line.get("vatRate").and_then(Value::as_f64).filter(|rate| *rate >= 0.0).unwrap_or(15.0);
        let inclusive = line.get("vatIncluded").and_then(Value::as_bool).unwrap_or(true);
        let base_gross_unit = if inclusive { price } else { price * (1.0 + rate / 100.0) };
        let mut line_gross = round2(qty * base_gross_unit);
        let base_net = round2(line_gross / (1.0 + rate / 100.0));
        subtotal += base_net;
        vat += line_gross - base_net;
        if let Some(modifiers) = line.get("modifiers").and_then(Value::as_array) {
            for modifier in modifiers {
                let Some(item_id) = modifier.get("itemId").and_then(Value::as_i64) else { continue };
                if item_id <= 0 { continue; }
                let Some(extra_price) = modifier.get("price").and_then(Value::as_f64) else { continue };
                let factor = modifier.get("consumptionQtyPerSelection").and_then(Value::as_f64).filter(|value| *value > 0.0).unwrap_or(1.0);
                let modifier_rate = modifier.get("vatRate").and_then(Value::as_f64).filter(|value| *value >= 0.0).unwrap_or(15.0);
                let modifier_inclusive = modifier.get("vatIncluded").and_then(Value::as_bool).unwrap_or(inclusive);
                let modifier_unit_price = extra_price / factor;
                let modifier_gross_unit = if modifier_inclusive {
                    modifier_unit_price
                } else {
                    modifier_unit_price * (1.0 + modifier_rate / 100.0)
                };
                let modifier_gross = round2(qty * factor * modifier_gross_unit);
                let modifier_net = round2(modifier_gross / (1.0 + modifier_rate / 100.0));
                subtotal += modifier_net;
                vat += modifier_gross - modifier_net;
                line_gross += modifier_gross;
            }
        }
        line["total"] = json!(line_gross);
        total += line_gross;
    }
    order["items"] = json!(items);
    order["subtotal"] = json!((subtotal * 100.0).round() / 100.0);
    order["vatAmount"] = json!((vat * 100.0).round() / 100.0);
    order["total"] = json!((total * 100.0).round() / 100.0);
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn add_item(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let order_id = required_i64(payload, "orderId")?;
    let menu_id = required_i64(payload, "menuItemId")?;
    let mut order = record(&tx, "order", order_id)?.ok_or("الطلب غير موجود")?;
    if !["open", "sent", "preparing", "ready", "served"].contains(&order.get("status").and_then(Value::as_str).unwrap_or("")) {
        return Err("لا يمكن تعديل هذا الطلب".into());
    }
    let menu = find_menu_item(&tx, menu_id)?;
    let item_id = required_i64(&menu, "itemId")?;
    let item = item_snapshot(&tx, item_id)?;
    let qty = payload.get("qty").and_then(Value::as_f64).unwrap_or(1.0);
    if !qty.is_finite() || qty <= 0.0 || qty > 1000.0 { return Err("الكمية غير صالحة".into()); }
    let modifiers = selected_modifiers(&menu, payload.get("modifiers").unwrap_or(&Value::Null))?;
    let unit_price = menu.get("price").and_then(Value::as_f64).unwrap_or(0.0);
    let line_id = order.get("items").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|line| line.get("id").and_then(Value::as_i64)).max().unwrap_or(0) + 1;
    let mut lines = order.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    lines.push(json!({
        "id": line_id, "menuItemId": menu_id, "erpItemId": item_id,
        "erpItemType": item["nature"], "erpVatRate": item["vatRate"],
        "nameSnapshot": menu.get("nameAr").cloned().unwrap_or(item["nameAr"].clone()),
        "qty": qty, "price": unit_price, "unitPrice": unit_price, "total": unit_price * qty,
        "vatRate": item["vatRate"], "vatIncluded": menu.get("vatIncluded").and_then(Value::as_bool).unwrap_or(true),
        "modifiers": modifiers, "kitchenStation": menu.get("kitchenStation").cloned().unwrap_or(Value::Null),
        "notes": text(payload, "notes"), "status": "pending", "sentAt": Value::Null,
        "createdAt": now_iso()
    }));
    order["items"] = json!(lines);
    recalc_order(&mut order);
    let result = write_record(&tx, "order", order_id, order)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn edit_line(conn: &mut Connection, payload: &Value, remove: bool) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let order_id = required_i64(payload, "orderId")?;
    let line_id = required_i64(payload, "itemId")?;
    let mut order = record(&tx, "order", order_id)?.ok_or("الطلب غير موجود")?;
    if ["billed", "cancelled"].contains(&order.get("status").and_then(Value::as_str).unwrap_or("")) {
        return Err("لا يمكن تعديل طلب مفوتر أو ملغى".into());
    }
    let mut lines = order.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    let idx = lines.iter().position(|line| line.get("id").and_then(Value::as_i64) == Some(line_id))
        .ok_or("السطر غير موجود")?;
    if lines[idx].get("sentAt").and_then(Value::as_str).is_some() ||
        lines[idx].get("status").and_then(Value::as_str) != Some("pending") {
        return Err("لا يمكن تعديل صنف أُرسل إلى المطبخ".into());
    }
    if remove {
        lines.remove(idx);
    } else {
        let qty = payload.get("qty").and_then(Value::as_f64).unwrap_or(1.0);
        if !qty.is_finite() || qty <= 0.0 || qty > 1000.0 { return Err("الكمية غير صالحة".into()); }
        lines[idx]["qty"] = json!(qty);
        lines[idx]["total"] = json!(qty * lines[idx].get("unitPrice").and_then(Value::as_f64).unwrap_or(0.0));
        lines[idx]["notes"] = text(payload, "notes").map_or(Value::Null, Value::String);
    }
    order["items"] = json!(lines);
    recalc_order(&mut order);
    let result = write_record(&tx, "order", order_id, order)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn send_to_kitchen(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let id = required_i64(payload, "orderId")?;
    let mut order = record(&tx, "order", id)?.ok_or("الطلب غير موجود")?;
    if ["billed", "cancelled"].contains(&order.get("status").and_then(Value::as_str).unwrap_or("")) {
        return Err("لا يمكن إرسال طلب مفوتر أو ملغى للمطبخ".into());
    }
    let now = now_iso();
    let mut sent_count = 0;
    if let Some(lines) = order.get_mut("items").and_then(Value::as_array_mut) {
        for line in lines {
            if line.get("status").and_then(Value::as_str) == Some("pending") &&
                line.get("sentAt").and_then(Value::as_str).is_none() {
                line["sentAt"] = json!(now);
                sent_count += 1;
            }
        }
    }
    if sent_count == 0 { return Err("لا توجد أصناف جديدة لإرسالها إلى المطبخ".into()); }
    order["status"] = json!("sent");
    order["sentAt"] = json!(now);
    let result = write_record(&tx, "order", id, order)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"order": result, "sentCount": sent_count}))
}

fn set_kitchen_status(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let id = required_i64(payload, "orderId")?;
    let line_id = required_i64(payload, "itemId")?;
    let status = text(payload, "status").ok_or("حالة المطبخ مطلوبة")?;
    if !["preparing", "ready", "served"].contains(&status.as_str()) { return Err("حالة المطبخ غير صالحة".into()); }
    let mut order = record(&tx, "order", id)?.ok_or("الطلب غير موجود")?;
    if ["billed", "cancelled"].contains(&order.get("status").and_then(Value::as_str).unwrap_or("")) {
        return Err("لا يمكن تحديث مطبخ طلب مفوتر أو ملغى".into());
    }
    let (all_served, all_ready, any_started) = {
        let lines = order.get_mut("items").and_then(Value::as_array_mut).ok_or("الطلب لا يحتوي أصنافاً")?;
        let line = lines.iter_mut().find(|line| line.get("id").and_then(Value::as_i64) == Some(line_id))
            .ok_or("سطر المطبخ غير موجود")?;
        if line.get("sentAt").and_then(Value::as_str).is_none() { return Err("أرسل الصنف إلى المطبخ أولاً".into()); }
        let old = line.get("status").and_then(Value::as_str).unwrap_or("");
        let valid = matches!((old, status.as_str()),
            ("pending", "preparing") | ("preparing", "ready") | ("ready", "served"));
        if !valid { return Err("لا يمكن تخطي مرحلة في دورة المطبخ".into()); }
        line["status"] = json!(status);
        line["updatedAt"] = json!(now_iso());
        let active: Vec<&Value> = lines.iter()
            .filter(|item| item.get("status").and_then(Value::as_str) != Some("cancelled"))
            .collect();
        (
            !active.is_empty() && active.iter().all(|item| item.get("status").and_then(Value::as_str) == Some("served")),
            !active.is_empty() && active.iter().all(|item| ["ready", "served"].contains(&item.get("status").and_then(Value::as_str).unwrap_or(""))),
            active.iter().any(|item| ["preparing", "ready", "served"].contains(&item.get("status").and_then(Value::as_str).unwrap_or(""))),
        )
    };
    if all_served {
        order["status"] = json!("served");
    } else if all_ready {
        order["status"] = json!("ready");
    } else if any_started {
        order["status"] = json!("preparing");
    }
    let result = write_record(&tx, "order", id, order)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn cancel_order(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let id = required_i64(payload, "orderId")?;
    let mut order = record(&tx, "order", id)?.ok_or("الطلب غير موجود")?;
    if order.get("status").and_then(Value::as_str) == Some("billed") { return Err("لا يمكن إلغاء طلب مفوتر؛ استخدم مسار مرتجع المبيعات".into()); }
    if order.get("items").and_then(Value::as_array).into_iter().flatten()
        .any(|line| line.get("status").and_then(Value::as_str) == Some("served")) {
        return Err("لا يمكن إلغاء طلب يحتوي أصنافاً تم تقديمها".into());
    }
    if let Some(lines) = order.get_mut("items").and_then(Value::as_array_mut) {
        for line in lines { line["status"] = json!("cancelled"); }
    }
    order["status"] = json!("cancelled");
    let table_id = order.get("tableId").and_then(Value::as_i64);
    let result = write_record(&tx, "order", id, order)?;
    if let Some(table_id) = table_id {
        if record(&tx, "table", table_id)?.and_then(|t| t.get("currentOrderId").and_then(Value::as_i64)) == Some(id) {
            update_table_order(&tx, table_id, None)?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn table_operation(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let order_id = required_i64(payload, "orderId")?;
    let operation = text(payload, "operation").ok_or("نوع العملية مطلوب")?;
    let mut source = record(&tx, "order", order_id)?.ok_or("الطلب غير موجود")?;
    if source.get("channel").and_then(Value::as_str) != Some("dine_in") ||
        source.get("status").and_then(Value::as_str) == Some("billed") ||
        source.get("status").and_then(Value::as_str) == Some("cancelled") {
        return Err("هذه العملية متاحة للطلبات النشطة داخل المطعم فقط".into());
    }
    let source_table_id = required_i64(&source, "tableId")?;
    let source_table = record(&tx, "table", source_table_id)?.ok_or("الطاولة الحالية غير موجودة")?;
    if source_table.get("currentOrderId").and_then(Value::as_i64) != Some(order_id) {
        return Err("ارتباط الطاولة بالطلب تغير؛ حدّث الشاشة قبل المتابعة".into());
    }
    let all_unsent = source.get("items").and_then(Value::as_array).into_iter().flatten()
        .all(|line| line.get("sentAt").and_then(Value::as_str).is_none());
    if operation == "move" {
        let target_id = required_i64(payload, "targetTableId")?;
        let target = record(&tx, "table", target_id)?.ok_or("الطاولة المستهدفة غير موجودة")?;
        if target.get("branchId") != source.get("branchId") ||
            target.get("status").and_then(Value::as_str) != Some("free") ||
            target.get("currentOrderId").and_then(Value::as_i64).is_some() {
            return Err("الطاولة المستهدفة مشغولة أو تتبع فرعاً آخر".into());
        }
        source["tableId"] = json!(target_id);
        let updated = write_record(&tx, "order", order_id, source)?;
        update_table_order(&tx, source_table_id, None)?;
        update_table_order(&tx, target_id, Some(order_id))?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(updated);
    }
    if !all_unsent { return Err("الدمج والتقسيم متاحان قبل إرسال الأصناف للمطبخ فقط".into()); }
    if operation == "merge" {
        let target_id = required_i64(payload, "targetOrderId")?;
        let mut target = record(&tx, "order", target_id)?.ok_or("الطلب المستهدف غير موجود")?;
        if target.get("channel").and_then(Value::as_str) != Some("dine_in") ||
            target.get("branchId") != source.get("branchId") ||
            target.get("status").and_then(Value::as_str) != Some("open") {
            return Err("يمكن الدمج مع طلب صالة مفتوح في الفرع نفسه فقط".into());
        }
        let target_table_id = required_i64(&target, "tableId")?;
        if record(&tx, "table", target_table_id)?
            .and_then(|table| table.get("currentOrderId").and_then(Value::as_i64)) != Some(target_id) {
            return Err("ارتباط الطاولة المستهدفة بالطلب تغير؛ حدّث الشاشة".into());
        }
        let mut target_lines = target.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        let source_lines = source.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut next_id = target_lines.iter().filter_map(|l| l.get("id").and_then(Value::as_i64)).max().unwrap_or(0) + 1;
        for mut line in source_lines {
            line["id"] = json!(next_id);
            next_id += 1;
            target_lines.push(line);
        }
        target["items"] = json!(target_lines);
        recalc_order(&mut target);
        let updated = write_record(&tx, "order", target_id, target)?;
        source["status"] = json!("cancelled");
        let _ = write_record(&tx, "order", order_id, source)?;
        update_table_order(&tx, source_table_id, None)?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(updated);
    }
    if operation == "split" {
        let target_table = required_i64(payload, "targetTableId")?;
        let target = record(&tx, "table", target_table)?.ok_or("الطاولة المستهدفة غير موجودة")?;
        if target.get("branchId") != source.get("branchId") ||
            target.get("status").and_then(Value::as_str) != Some("free") ||
            target.get("currentOrderId").and_then(Value::as_i64).is_some() {
            return Err("اختر طاولة متاحة من الفرع نفسه".into());
        }
        let selected = payload.get("itemIds").and_then(Value::as_array).cloned().unwrap_or_default();
        if selected.is_empty() { return Err("اختر صنفاً واحداً على الأقل للتقسيم".into()); }
        let selected_ids: Vec<i64> = selected.iter().filter_map(Value::as_i64).collect();
        let mut source_lines = source.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut moved = Vec::new();
        source_lines.retain(|line| {
            let take = line.get("id").and_then(Value::as_i64).is_some_and(|id| selected_ids.contains(&id));
            if take { moved.push(line.clone()); }
            !take
        });
        if moved.is_empty() || moved.len() != selected_ids.len() { return Err("راجع الأصناف المحددة للتقسيم".into()); }
        if !source_lines.iter().any(|line| line.get("status").and_then(Value::as_str) != Some("cancelled")) {
            return Err("لا تترك الطلب الأصلي بلا أصناف فعالة؛ انقل الطلب بالكامل بدلاً من تقسيمه".into());
        }
        source["items"] = json!(source_lines);
        recalc_order(&mut source);
        let _ = write_record(&tx, "order", order_id, source)?;
        let new_id = allocate_id(&tx, "order")?;
        for (idx, line) in moved.iter_mut().enumerate() { line["id"] = json!(idx as i64 + 1); }
        let row = json!({
            "branchId": target["branchId"], "orderNumber": format!("R-{}-{:04}", Utc::now().format("%y%m%d"), new_id),
            "channel": "dine_in", "tableId": target_table, "status": "open",
            "guestCount": payload.get("guestCount").and_then(Value::as_i64).unwrap_or(1).clamp(1,100),
            "items": moved, "createdAt": now_iso(), "sentAt": null, "salesInvoiceId": null
        });
        let mut row = row;
        recalc_order(&mut row);
        let updated = write_record(&tx, "order", new_id, row)?;
        update_table_order(&tx, target_table, Some(new_id))?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(json!({"activeOrder": updated, "activeOrderId": new_id}));
    }
    Err("عملية الطاولة غير مدعومة".into())
}

fn delete_master(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let kind = text(payload, "kind").ok_or("حدد نوع السجل")?;
    validate_master_kind(&kind)?;
    let id = required_i64(payload, "id")?;
    if kind == "table" {
        let row = record(&tx, &kind, id)?.ok_or("السجل غير موجود")?;
        if row.get("currentOrderId").and_then(Value::as_i64).is_some() {
            return Err("لا يمكن حذف طاولة مرتبطة بطلب".into());
        }
    }
    if kind == "posGroup" && list_records(&tx, "posSubgroup", None)?.iter()
        .any(|row| row.get("parentPosGroupId").and_then(Value::as_i64) == Some(id)) {
        return Err("عطّل أو انقل المجموعات الفرعية قبل حذف المجموعة".into());
    }
    if kind == "category" && !list_records(&tx, "menuItem", None)?.iter()
        .any(|item| item.get("categoryId").and_then(Value::as_i64) == Some(id)) {
        // Safe to delete only when no menu items refer to it.
    } else if kind == "category" {
        return Err("انقل أصناف القائمة من هذا القسم قبل حذفه".into());
    }
    if kind == "menuItem" && list_records(&tx, "order", None)?.iter().any(|order| {
        order.get("items").and_then(Value::as_array).into_iter().flatten()
            .any(|line| line.get("menuItemId").and_then(Value::as_i64) == Some(id))
    }) {
        return Err("لا يمكن حذف صنف مستخدم في طلب محفوظ؛ عطّله من القائمة".into());
    }
    let n = tx.execute("DELETE FROM restaurant_records WHERE kind=?1 AND id=?2", params![kind, id])
        .map_err(|e| e.to_string())?;
    if n == 0 { return Err("السجل غير موجود".into()); }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"ok": true}))
}

fn bill_order(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let id = required_i64(payload, "orderId")?;
    let invoice_uuid = text(payload, "invoiceUuid").ok_or("مرجع الفاتورة مطلوب")?;
    let mut order = record(&tx, "order", id)?.ok_or("الطلب غير موجود")?;
    if order.get("status").and_then(Value::as_str) == Some("billed") {
        let existing = order.get("invoiceUuid").and_then(Value::as_str);
        if existing == Some(invoice_uuid.as_str()) { return Ok(order); }
        return Err("الطلب مفوتر بفاتورة أخرى".into());
    }
    if order.get("status").and_then(Value::as_str) == Some("cancelled") { return Err("الطلب ملغى".into()); }
    order["status"] = json!("billed");
    order["invoiceUuid"] = json!(invoice_uuid);
    order["invoiceNo"] = text(payload, "invoiceNo").map_or(Value::Null, Value::String);
    order["billedAt"] = json!(now_iso());
    let table_id = order.get("tableId").and_then(Value::as_i64);
    let result = write_record(&tx, "order", id, order)?;
    if let Some(table_id) = table_id {
        if record(&tx, "table", table_id)?.and_then(|t| t.get("currentOrderId").and_then(Value::as_i64)) == Some(id) {
            update_table_order(&tx, table_id, None)?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn cache_cloud_pos_groups(conn: &mut Connection, payload: &Value) -> Result<Value, String> {
    let company_id = required_i64(payload, "companyId")?;
    let groups = payload.get("groups").and_then(Value::as_array).ok_or("مجموعات العرض غير صالحة")?;
    let subgroups = payload.get("subgroups").and_then(Value::as_array).ok_or("المجموعات الفرعية غير صالحة")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM restaurant_records WHERE kind IN ('cloudPosGroup','cloudPosSubgroup')",
        [],
    ).map_err(|e| e.to_string())?;
    for (kind, rows) in [("cloudPosGroup", groups), ("cloudPosSubgroup", subgroups)] {
        for row in rows {
            let id = required_i64(row, "id")?;
            let mut cached = row.clone();
            cached["companyId"] = json!(company_id);
            write_record(&tx, kind, id, cached)?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "groups": groups.len(), "subgroups": subgroups.len() }))
}

#[tauri::command]
pub fn restaurant_local_command(action: String, payload_json: String) -> Result<Value, String> {
    let payload: Value = serde_json::from_str(&payload_json).map_err(|e| e.to_string())?;
    let mut conn = db::open().map_err(|e| e.to_string())?;
    let result = match action.as_str() {
        "list" => {
            let kind = text(&payload, "kind").ok_or("حدد نوع السجل")?;
            validate_master_kind(&kind).or_else(|_| {
                if ["order", "cloudPosGroup", "cloudPosSubgroup"].contains(&kind.as_str()) {
                    Ok(())
                } else {
                    Err("نوع سجل المطعم غير مسموح".into())
                }
            })?;
            json!(list_records(&conn, &kind, payload.get("branchId").and_then(Value::as_i64))?)
        }
        "cachePosGroups" => cache_cloud_pos_groups(&mut conn, &payload)?,
        "save" => save_master(&mut conn, &payload)?,
        "delete" => delete_master(&mut conn, &payload)?,
        "createOrder" => create_order(&mut conn, &payload)?,
        "addItem" => add_item(&mut conn, &payload)?,
        "updateItem" => edit_line(&mut conn, &payload, false)?,
        "removeItem" => edit_line(&mut conn, &payload, true)?,
        "sendOrder" => send_to_kitchen(&mut conn, &payload)?,
        "kitchenStatus" => set_kitchen_status(&mut conn, &payload)?,
        "cancelOrder" => cancel_order(&mut conn, &payload)?,
        "tableOperation" => table_operation(&mut conn, &payload)?,
        "billOrder" => bill_order(&mut conn, &payload)?,
        _ => return Err("عملية المطعم غير معروفة".into()),
    };
    if action != "list" {
        crate::lan::bump_version(&conn).map_err(|e| e.to_string())?;
    }
    Ok(result)
}
