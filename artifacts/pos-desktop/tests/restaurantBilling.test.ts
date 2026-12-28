import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateRestaurantInvoiceTotals,
  flattenRestaurantInvoiceLines,
} from "../src/lib/restaurantBilling.ts";

const catalog = [
  { id: 1, cloudId: 101, nameAr: "بيتزا", nameEn: "Pizza", nature: "stock", vatRate: 15, costPrice: 20 },
  { id: 2, cloudId: 202, nameAr: "جبن", nameEn: "Cheese", nature: "stock", vatRate: 5, costPrice: 4 },
] as any[];

const orderLine = (modifiers: any[] = []) => ({
  id: 1,
  menuItemId: 11,
  erpItemId: 101,
  erpItemType: "stock",
  erpVatRate: 15,
  nameSnapshot: "بيتزا",
  qty: 2,
  price: 100,
  vatRate: 15,
  vatIncluded: true,
  status: "pending",
  modifiers,
}) as any;

test("restaurant billing keeps the menu price and adds linked modifiers once", () => {
  const lines = flattenRestaurantInvoiceLines([
    orderLine([{
      itemId: 202,
      itemType: "stock",
      option: "جبن إضافي",
      optionEn: "Extra cheese",
      price: 10,
      consumptionQtyPerSelection: 0.5,
      vatRate: 5,
      vatIncluded: true,
    }]),
  ], catalog, false, [{ id: 11, nameEn: "Pizza" }] as any);

  assert.equal(lines.length, 2);
  assert.equal(lines[0].cloudItemId, 101);
  assert.equal(lines[0].qty, 2);
  assert.equal(lines[0].grossUnitPrice, 100);
  assert.equal(lines[1].cloudItemId, 202);
  assert.equal(lines[1].qty, 1);
  assert.equal(lines[1].grossUnitPrice, 20);
  assert.equal(lines[1].nameEn, "Extra cheese");

  const totals = calculateRestaurantInvoiceTotals(lines);
  assert.deepEqual(totals, { subtotal: 192.96, vat: 27.04, total: 220 });
});

test("unlinked menu modifiers do not create a parallel invoice item", () => {
  const lines = flattenRestaurantInvoiceLines([
    { ...orderLine([{ itemId: null, option: "صوص", price: 5 }]), erpItemId: 1 },
  ], catalog, true, [{ id: 11, nameEn: "Pizza" }] as any);

  assert.equal(lines.length, 1);
  assert.equal(lines[0].localItemId, 1);
  assert.equal(lines[0].grossUnitPrice, 100);
});

test("standalone billing rejects catalog items not present on the device", () => {
  assert.throws(() => flattenRestaurantInvoiceLines([
    { ...orderLine(), erpItemId: 999 },
  ], catalog, true, [] as any), /غير موجود/);
});
