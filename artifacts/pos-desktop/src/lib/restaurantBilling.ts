import type { LocalItem } from "./items.ts";
import type { RestaurantMenuItem, RestaurantOrderLine } from "./restaurant.ts";

export type RestaurantInvoiceLine = {
  localItemId?: number;
  cloudItemId?: number;
  itemType: "stock" | "service";
  nameAr: string;
  nameEn?: string | null;
  qty: number;
  grossUnitPrice: number;
  vatRate: number;
  costPrice?: number;
};

export function flattenRestaurantInvoiceLines(
  lines: RestaurantOrderLine[],
  catalog: LocalItem[],
  standalone: boolean,
  menu: RestaurantMenuItem[],
): RestaurantInvoiceLine[] {
  const result: RestaurantInvoiceLine[] = [];
  const resolve = (canonicalId: number, preferredType?: string | null) => {
    const item = catalog.find((entry) => standalone
      ? entry.id === canonicalId
      : entry.cloudId === canonicalId);
    const itemType = preferredType === "service" || item?.nature === "service" ? "service" : "stock";
    return { item, itemType: itemType as "stock" | "service" };
  };
  for (const line of lines) {
    const itemId = Number(line.erpItemId ?? line.menuItemId);
    if (!itemId) throw new Error("يرجى ربط كل صنف قائمة بصنف موجود في النظام.");
    const base = resolve(itemId, line.erpItemType);
    if (!standalone && !base.item?.cloudId) throw new Error("اسحب دليل الأصناف من السحابة قبل فوترة طلب المطعم.");
    if (standalone && !base.item) throw new Error("صنف الطلب غير موجود في قاعدة الأصناف المحلية.");
    const baseRate = Number(line.erpVatRate ?? line.vatRate ?? base.item?.vatRate ?? 0);
    const basePrice = Number(line.price ?? line.unitPrice ?? 0);
    const baseGross = line.vatIncluded === false ? basePrice * (1 + baseRate / 100) : basePrice;
    result.push({
      localItemId: base.item?.id,
      cloudItemId: base.item?.cloudId ?? itemId,
      itemType: base.itemType,
      nameAr: line.nameSnapshot,
      nameEn: menu.find((item) => item.id === line.menuItemId)?.nameEn ?? base.item?.nameEn,
      qty: Number(line.qty),
      grossUnitPrice: Number(baseGross.toFixed(4)),
      vatRate: baseRate,
      costPrice: base.item?.costPrice ?? 0,
    });
    for (const modifier of line.modifiers ?? []) {
      const modifierItemId = Number((modifier as any).itemId);
      if (!modifierItemId) continue;
      const mapped = resolve(modifierItemId, (modifier as any).itemType);
      if (!standalone && !mapped.item?.cloudId) throw new Error("اربط صنف الإضافة في دليل الأصناف السحابي.");
      if (standalone && !mapped.item) throw new Error("صنف الإضافة غير موجود محلياً.");
      const rawFactor = Number((modifier as any).consumptionQtyPerSelection ?? 1);
      if (!Number.isFinite(rawFactor) || rawFactor <= 0) throw new Error("كمية استهلاك الإضافة غير صالحة.");
      const qty = Number(line.qty) * rawFactor;
      const rate = Number((modifier as any).vatRate ?? mapped.item?.vatRate ?? 0);
      const price = Number((modifier as any).price ?? 0) / rawFactor;
      const gross = (modifier as any).vatIncluded === false ? price * (1 + rate / 100) : price;
      result.push({
        localItemId: mapped.item?.id,
        cloudItemId: mapped.item?.cloudId ?? modifierItemId,
        itemType: mapped.itemType,
        nameAr: String((modifier as any).option ?? line.nameSnapshot),
        nameEn: (modifier as any).optionEn ?? mapped.item?.nameEn,
        qty,
        grossUnitPrice: Number(gross.toFixed(4)),
        vatRate: rate,
        costPrice: mapped.item?.costPrice ?? 0,
      });
    }
  }
  return result;
}

export function calculateRestaurantInvoiceTotals(lines: RestaurantInvoiceLine[]) {
  let subtotal = 0;
  let vat = 0;
  for (const line of lines) {
    const gross = Number((line.qty * line.grossUnitPrice).toFixed(2));
    const net = line.vatRate > 0 ? Number((gross / (1 + line.vatRate / 100)).toFixed(2)) : gross;
    subtotal += net;
    vat += gross - net;
  }
  subtotal = Number(subtotal.toFixed(2));
  vat = Number(vat.toFixed(2));
  return { subtotal, vat, total: Number((subtotal + vat).toFixed(2)) };
}
