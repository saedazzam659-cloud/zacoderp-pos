import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import type { ApiClient } from "../lib/api";
import { getCompanyProfile, useUiLanguage } from "../lib/appSettings";
import { listItems, type LocalItem } from "../lib/items";
import { listCustomers, type LocalCustomer } from "../lib/customers";
import { generateZatcaQr } from "../lib/zatca";
import { prepareOfflineInvoiceForZatca } from "../lib/zatca/localQueue";
import { getOfflineInvoiceByUuid, saveOfflineInvoice, type OfflineInvoicePayload } from "../lib/invoices";
import { listPrinters, printReceipt, type ReceiptLine } from "../lib/peripherals";
import { adjustStockShared } from "../lib/stock";
import { calculateRestaurantInvoiceTotals, flattenRestaurantInvoiceLines, type RestaurantInvoiceLine } from "../lib/restaurantBilling";
import {
  createRestaurantRepository,
  type RestaurantCategory, type RestaurantChannel, type RestaurantKind,
  type RestaurantMenuItem, type RestaurantModifierGroup, type RestaurantOrder,
  type RestaurantOrderLine, type RestaurantReservation, type RestaurantStation,
  type RestaurantTable,
} from "../lib/restaurant";
import { TAURI_MODE } from "../lib/tauri-shim";

type Tab = "floor" | "service" | "kitchen" | "reservations" | "setup" | "online" | "reports";
type Props = {
  api: ApiClient | null;
  standalone: boolean;
  branchId?: number | null;
  companyId?: number | null;
  companyName: string;
  posSessionId?: number;
  isAdmin: boolean;
  isActive?: boolean;
  vatNumber?: string;
};

const baseInput: React.CSSProperties = {
  boxSizing: "border-box", width: "100%", minHeight: 38, border: "1px solid #cbd5e1",
  borderRadius: 9, padding: "8px 10px", background: "#fff", color: "#0f172a", fontSize: 13,
};
const primaryButton: React.CSSProperties = {
  border: 0, borderRadius: 9, padding: "9px 13px", color: "#fff", background: "#087f72",
  cursor: "pointer", fontWeight: 700,
};
const secondaryButton: React.CSSProperties = {
  border: "1px solid #cbd5e1", borderRadius: 9, padding: "8px 11px", color: "#0f172a",
  background: "#fff", cursor: "pointer", fontWeight: 650,
};

export default function RestaurantDesktop({
  api, standalone, branchId, companyId, companyName, posSessionId, isAdmin, isActive = true, vatNumber,
}: Props) {
  const language = useUiLanguage();
  const t = (ar: string, en: string) => language === "en" ? en : ar;
  const repo = useMemo(() => createRestaurantRepository(api, standalone), [api, standalone]);
  const [tab, setTab] = useState<Tab>("floor");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [categories, setCategories] = useState<RestaurantCategory[]>([]);
  const [menu, setMenu] = useState<RestaurantMenuItem[]>([]);
  const [stations, setStations] = useState<RestaurantStation[]>([]);
  const [availablePrinters, setAvailablePrinters] = useState<string[]>([]);
  const [kitchenPrinters, setKitchenPrinters] = useState<Record<string, string>>({});
  const [orders, setOrders] = useState<RestaurantOrder[]>([]);
  const [reservations, setReservations] = useState<RestaurantReservation[]>([]);
  const [catalog, setCatalog] = useState<LocalItem[]>([]);
  const [customers, setCustomers] = useState<LocalCustomer[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<LocalCustomer | null>(null);
  const [billingCustomer, setBillingCustomer] = useState<LocalCustomer | null>(null);
  const [billingCustomerName, setBillingCustomerName] = useState("");
  const [activeOrder, setActiveOrder] = useState<RestaurantOrder | null>(null);
  const [channel, setChannel] = useState<RestaurantChannel>("dine_in");
  const [activeCategory, setActiveCategory] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [modifierTarget, setModifierTarget] = useState<RestaurantMenuItem | null>(null);
  const [modifierChoices, setModifierChoices] = useState<Record<string, string[]>>({});
  const [targetTableId, setTargetTableId] = useState("");
  const [targetOrderId, setTargetOrderId] = useState("");
  const [splitIds, setSplitIds] = useState<number[]>([]);
  const [qrRequests, setQrRequests] = useState<any[]>([]);
  const [integrations, setIntegrations] = useState<any[]>([]);
  const [providerOrders, setProviderOrders] = useState<any[]>([]);
  const [tableQrPreview, setTableQrPreview] = useState<{ tableName: string; url: string; dataUrl: string } | null>(null);
  const [selectedIntegrationId, setSelectedIntegrationId] = useState("");
  const [deliveryIntegrationError, setDeliveryIntegrationError] = useState("");
  const [resName, setResName] = useState("");
  const [resPhone, setResPhone] = useState("");
  const [resGuests, setResGuests] = useState("2");
  const [resDate, setResDate] = useState("");
  const [resTableId, setResTableId] = useState("");
  const [tableForm, setTableForm] = useState({ code: "", nameAr: "", nameEn: "", area: "", capacity: "4" });
  const [categoryForm, setCategoryForm] = useState({ code: "", nameAr: "", nameEn: "" });
  const [menuForm, setMenuForm] = useState({
    code: "", nameAr: "", nameEn: "", categoryId: "", itemId: "", price: "", station: "", modifiersJson: "",
  });
  const [stationForm, setStationForm] = useState({ stationKey: "", nameAr: "", nameEn: "" });
  const [editKind, setEditKind] = useState<RestaurantKind | null>(null);
  const [editId, setEditId] = useState<number | null>(null);

  const refresh = useCallback(async (keepActive = true) => {
    try {
      const [tableRows, categoryRows, menuRows, stationRows, orderRows, reservationRows, itemRows, customerRows] =
        await Promise.all([
          repo.listTables(branchId),
          repo.listCategories(),
          repo.listMenuItems(),
          repo.listStations(),
          repo.listOrders(branchId),
          repo.listReservations(branchId),
          listItems(),
          listCustomers(),
        ]);
      setTables(tableRows);
      setCategories(categoryRows);
      setMenu(menuRows);
      setStations(stationRows);
      setOrders(orderRows);
      setReservations(reservationRows);
      setCatalog(itemRows.filter((item) => !item.deleted));
      setCustomers(customerRows);
      if (keepActive && activeOrder) {
        const updated = await repo.getOrder(activeOrder.id).catch(() => null);
        if (updated) setActiveOrder(updated);
        else setActiveOrder(null);
      }
      setError("");
    } catch (e: any) {
      setError(e?.message ?? (language === "en" ? "Could not load restaurant data" : "تعذر تحميل بيانات المطعم"));
    } finally {
      setLoading(false);
    }
  }, [repo, branchId, activeOrder?.id, language]);

  useEffect(() => {
    if (TAURI_MODE !== "tauri") return;
    void listPrinters().then((rows) => setAvailablePrinters(rows.map((printer) => printer.name))).catch(() => setAvailablePrinters([]));
  }, []);
  useEffect(() => {
    setKitchenPrinters(Object.fromEntries(stations.map((station) => [
      station.stationKey,
      localStorage.getItem(`pos_desktop_restaurant_printer_${station.stationKey}`) ?? "",
    ])));
  }, [stations]);

  useEffect(() => {
    if (!isActive) return;
    void refresh(false);
    const timer = window.setInterval(() => void refresh(), 6000);
    return () => window.clearInterval(timer);
  }, [refresh, isActive]);

  const activeMenu = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return menu.filter((item) => item.isActive !== false && item.showInPos !== false &&
      (!activeCategory || item.categoryId === activeCategory) &&
      (!term || `${item.nameAr} ${item.nameEn ?? ""} ${item.code}`.toLocaleLowerCase().includes(term)));
  }, [menu, search, activeCategory]);
  const openOrders = orders.filter((order) => !["billed", "cancelled"].includes(order.status));
  const freeTables = tables.filter((table) =>
    table.isActive !== false && table.status === "free" && (!branchId || table.branchId === branchId),
  );

  const withBusy = async (run: () => Promise<unknown>, success?: string, keepActive = true) => {
    setBusy(true); setError(""); setNotice("");
    try {
      await run();
      if (success) setNotice(success);
      await refresh(keepActive);
    } catch (e: any) {
      setError(e?.message ?? t("تعذر إتمام العملية", "The operation failed"));
    } finally {
      setBusy(false);
    }
  };

  async function openTable(table: RestaurantTable) {
    setBusy(true); setError(""); setNotice("");
    try {
      const active = table.currentOrderId
        ? await repo.getOrder(table.currentOrderId).catch(() => null)
        : null;
      if (active) {
        setBillingCustomerName(active.customerName ?? "");
        setBillingCustomer(customers.find((customer) =>
          customer.nameAr === active.customerName && (customer.phone ?? "") === (active.customerPhone ?? ""),
        ) ?? null);
        setActiveOrder(active);
      } else {
        const order = await repo.createOrder({
          branchId: table.branchId || branchId,
          channel: "dine_in", tableId: table.id, guestCount: 2,
        });
        setBillingCustomer(null); setBillingCustomerName("");
        setActiveOrder(order);
        await refresh(false);
      }
    } catch (e: any) {
      setError(e?.message ?? t("تعذر فتح الطاولة", "Could not open table"));
    } finally { setBusy(false); }
  }

  async function createServiceOrder(kind: "takeaway" | "delivery") {
    if (!branchId) { setError(t("حدد فرع نقطة البيع أولاً", "Select a POS branch first")); return; }
    if (kind === "delivery" && (!customerName.trim() || !customerPhone.trim() || deliveryAddress.trim().length < 4)) {
      setError(t("أدخل اسم العميل ورقم الهاتف وعنواناً واضحاً للتوصيل", "Enter the customer, phone, and a delivery address")); return;
    }
    const order = await repo.createOrder({
      branchId, channel: kind, customerName: customerName.trim() || undefined,
      customerPhone: customerPhone.trim() || undefined,
      deliveryAddress: kind === "delivery" ? deliveryAddress.trim() : undefined,
    });
    setBillingCustomer(selectedCustomer);
    setBillingCustomerName(selectedCustomer?.nameAr ?? customerName.trim());
    setActiveOrder(order);
    setCustomerName(""); setCustomerPhone(""); setDeliveryAddress("");
    setSelectedCustomer(null);
  }

  async function openExistingOrder(orderId: number) {
    try {
      const order = await repo.getOrder(orderId);
      setBillingCustomerName(order.customerName ?? "");
      setBillingCustomer(customers.find((customer) =>
        customer.nameAr === order.customerName && (customer.phone ?? "") === (order.customerPhone ?? ""),
      ) ?? null);
      setActiveOrder(order);
    } catch (e: any) {
      setError(e?.message ?? t("تعذر فتح الطلب", "Could not open the order"));
    }
  }

  function selectedModifierPayload(): Array<{ groupId: string; optionIds: string[] }> {
    return Object.entries(modifierChoices).filter(([, ids]) => ids.length > 0)
      .map(([groupId, optionIds]) => ({ groupId, optionIds }));
  }

  async function addMenuItem(item: RestaurantMenuItem, modifiers = selectedModifierPayload()) {
    if (!activeOrder) return;
    const saved = await repo.addItem(activeOrder.id, { menuItemId: item.id, qty: 1, modifiers });
    setActiveOrder(saved as RestaurantOrder);
    setModifierTarget(null); setModifierChoices({});
    await refresh(false);
  }

  async function addOrChooseModifiers(item: RestaurantMenuItem) {
    if (!activeOrder) { setError(t("افتح طلباً قبل إضافة الأصناف", "Open an order before adding items")); return; }
    if (item.modifierGroups?.length) {
      const initial: Record<string, string[]> = {};
      for (const group of item.modifierGroups) initial[String(group.id)] = [];
      setModifierChoices(initial);
      setModifierTarget(item);
      return;
    }
    await withBusy(() => addMenuItem(item));
  }

  async function printKitchen(order: RestaurantOrder, newlySentIds: Set<number>) {
    if (TAURI_MODE !== "tauri" || newlySentIds.size === 0) return;
    try {
      const printers = await listPrinters();
      const defaultPrinter = localStorage.getItem("pos_desktop_peripherals_printer") ||
        printers.find((printer) => printer.isDefault)?.name;
      const sent = order.items.filter((line) => newlySentIds.has(line.id) && line.sentAt && line.status !== "cancelled");
      if (!sent.length) return;
      if (!defaultPrinter && sent.every((line) => !kitchenPrinters[line.kitchenStation ?? ""])) {
        setNotice(t("أُرسل الطلب للمطبخ، لكن لم تُحدد طابعة محلية للتذكرة.", "Order sent; no local kitchen printer is configured."));
        return;
      }
      const byStation = new Map<string, RestaurantOrderLine[]>();
      for (const line of sent) {
        const key = line.kitchenStation || "";
        byStation.set(key, [...(byStation.get(key) ?? []), line]);
      }
      for (const [stationKey, stationLines] of byStation) {
        const printerName = kitchenPrinters[stationKey] || defaultPrinter;
        if (!printerName) continue;
        const stationName = stations.find((station) => station.stationKey === stationKey);
        const body: ReceiptLine[] = [
          { text: `${t("طلب مطبخ", "KITCHEN TICKET")} ${order.orderNumber}`, bold: true, center: true },
          ...(stationName ? [{ text: language === "en" ? stationName.nameEn || stationName.nameAr : stationName.nameAr, bold: true, center: true }] : []),
          { text: `${t("القناة", "Channel")}: ${channelLabel(order.channel, language)}` },
          ...(order.tableId ? [{ text: `${t("الطاولة", "Table")}: ${tableLabel(order.tableId)}` }] : []),
          { text: "--------------------------------" },
          ...stationLines.map((line) => ({
            text: `${line.qty} × ${language === "en" ? menu.find((item) => item.id === line.menuItemId)?.nameEn || line.nameSnapshot : line.nameSnapshot}${line.modifiers?.length ? ` (${line.modifiers.map((m: any) => m.option).join(", ")})` : ""}${line.notes ? ` — ${line.notes}` : ""}`,
            bold: true,
          })),
        ];
        await printReceipt({ printerName, header: [{ text: companyName, center: true }], body, footer: [{ text: new Date().toLocaleString(), center: true }], cut: true });
      }
    } catch (e: any) {
      setNotice(t(`أُرسل الطلب للمطبخ؛ تعذرت الطباعة: ${e?.message ?? e}`, `Order sent; local printing failed: ${e?.message ?? e}`));
    }
  }

  async function sendKitchen() {
    if (!activeOrder) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const newlySentIds = new Set(activeOrder.items.filter((line) => !line.sentAt && line.status === "pending").map((line) => line.id));
      const result = await repo.sendOrder(activeOrder.id);
      const order = (result as any).order as RestaurantOrder;
      setActiveOrder(order);
      await printKitchen(order, newlySentIds);
      await refresh(false);
    } catch (e: any) { setError(e?.message ?? t("تعذر إرسال الطلب للمطبخ", "Could not send order to kitchen")); }
    finally { setBusy(false); }
  }

  async function saveMaster(kind: RestaurantKind, form: Record<string, unknown>, reset: () => void) {
    if (standalone && !isAdmin) { setError(t("إعدادات المطعم للمسؤول المحلي فقط", "Restaurant setup requires a local admin")); return; }
    const row = editKind === kind && editId ? { ...form, id: editId } : form;
    if (kind === "menuItem") {
      const item = catalog.find((entry) => entry.id === Number(row.itemId));
      if (!item) { setError(t("اربط صنفاً موجوداً في دليل الأصناف", "Choose an existing catalog item")); return; }
      if (!standalone && !item.cloudId) { setError(t("اسحب الصنف من السحابة قبل ربطه بالقائمة", "Pull this item from the cloud before linking it")); return; }
      row.itemId = standalone ? item.id : item.cloudId;
    }
    await withBusy(async () => {
      await repo.saveMaster(kind, row);
      reset();
      setEditKind(null); setEditId(null);
    }, t("تم الحفظ", "Saved"));
  }

  function editMaster(kind: RestaurantKind, row: any) {
    setEditKind(kind); setEditId(Number(row.id));
    if (kind === "table") setTableForm({
      code: row.code ?? "", nameAr: row.nameAr ?? "", nameEn: row.nameEn ?? "",
      area: row.area ?? "", capacity: String(row.capacity ?? 4),
    });
    if (kind === "category") setCategoryForm({ code: row.code ?? "", nameAr: row.nameAr ?? "", nameEn: row.nameEn ?? "" });
    if (kind === "menuItem") setMenuForm({
      code: row.code ?? "", nameAr: row.nameAr ?? "", nameEn: row.nameEn ?? "",
      categoryId: String(row.categoryId ?? ""),
      itemId: String(standalone
        ? (row.itemId ?? row.erpItemId ?? "")
        : (catalog.find((item) => item.cloudId === Number(row.itemId ?? row.erpItemId))?.id ?? "")),
      price: String(row.price ?? ""), station: row.kitchenStation ?? "",
      modifiersJson: row.modifierGroups?.length ? JSON.stringify(row.modifierGroups, null, 2) : "",
    });
    if (kind === "station") setStationForm({ stationKey: row.stationKey ?? "", nameAr: row.nameAr ?? "", nameEn: row.nameEn ?? "" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function billOrder(method: "cash" | "card") {
    if (!activeOrder) return;
    setBusy(true); setError(""); setNotice("");
    let appliedStock: Array<{ itemId: number; qty: number }> = [];
    try {
      const activeLines = activeOrder.items.filter((line) => line.status !== "cancelled");
      if (!activeLines.length) throw new Error(t("لا توجد أصناف قابلة للفوترة", "There are no billable items"));
      const billingLines = flattenRestaurantInvoiceLines(activeLines, catalog, standalone, menu);
      if (!billingLines.length) throw new Error(t("تعذر ربط أصناف الطلب بدليل الأصناف", "Could not link order lines to the item catalog"));
      const linkedCustomer = customers.find((customer) =>
        customer.nameAr === activeOrder.customerName && (customer.phone ?? "") === (activeOrder.customerPhone ?? ""),
      ) ?? (billingCustomer && (!activeOrder.customerName || billingCustomer.nameAr === activeOrder.customerName)
        ? billingCustomer
        : selectedCustomer && selectedCustomer.nameAr === activeOrder.customerName &&
          (selectedCustomer.phone ?? "") === (activeOrder.customerPhone ?? "") ? selectedCustomer : null);
      let printerFailed = false;

      if (standalone) {
        const totals = calculateRestaurantInvoiceTotals(billingLines);
        const ts = new Date().toISOString();
        const profile = getCompanyProfile();
        const invoiceKey = `restaurant-order-${activeOrder.id}`;
        const priorInvoice = await getOfflineInvoiceByUuid(invoiceKey);
        const payload: OfflineInvoicePayload = {
          paymentMethod: method,
          customerName: linkedCustomer?.nameAr ?? activeOrder.customerName ?? (billingCustomerName.trim() || undefined),
          customerId: linkedCustomer?.id ?? null,
          kind: "sale",
          subtotal: totals.subtotal,
          vat: totals.vat,
          grandTotal: totals.total,
          timestamp: ts,
          lines: billingLines.map((line) => ({
            itemId: line.localItemId!,
            nameAr: line.nameAr,
            qty: line.qty,
            unitPrice: line.grossUnitPrice,
            vatRate: Number(line.vatRate ?? 0),
            cost: line.costPrice ?? 0,
          })),
        };
        const qr = await generateZatcaQr({
          sellerName: profile.name || companyName,
          vatNumber: profile.vat || vatNumber || "",
          timestamp: ts, invoiceTotal: totals.total.toFixed(2), vatTotal: totals.vat.toFixed(2),
        }).catch(() => null);
        const client = (await import("../lib/bridge")).isClient();
        if (client && !priorInvoice) {
          try {
            for (const line of billingLines.filter((entry) => entry.itemType === "stock")) {
              await adjustStockShared(line.localItemId!, -line.qty);
              appliedStock.push({ itemId: line.localItemId!, qty: line.qty });
            }
          } catch (e) {
            for (const applied of appliedStock) await adjustStockShared(applied.itemId, applied.qty).catch(() => null);
            appliedStock = [];
            throw e;
          }
        }
        let saved;
        try {
          saved = await saveOfflineInvoice(payload, qr ?? undefined, undefined, invoiceKey);
        } catch (e) {
          if (client) for (const applied of appliedStock) await adjustStockShared(applied.itemId, applied.qty).catch(() => null);
          throw e;
        }
        if (!client && !priorInvoice) {
          for (const line of billingLines.filter((entry) => entry.itemType === "stock")) {
            await adjustStockShared(line.localItemId!, -line.qty).catch(() => null);
          }
        }
        await prepareOfflineInvoiceForZatca(saved, payload).catch(() => null);
        appliedStock = [];
        await repo.billOrder(activeOrder.id, saved.localUuid, saved.invoiceNo);
        await printRestaurantReceipt(activeOrder, billingLines, totals, method, companyName, language).catch(() => { printerFailed = true; });
        setNotice(t(
          `تم حفظ الفاتورة ${saved.invoiceNo} وربطها بطلب المطعم.${printerFailed ? " تعذرت الطباعة؛ الفاتورة محفوظة." : ""}`,
          `Invoice ${saved.invoiceNo} saved and linked to the order.${printerFailed ? " Printing failed; the invoice is saved." : ""}`,
        ));
      } else {
        if (!api || !companyId || !branchId) throw new Error(t("بيانات الشركة أو الفرع غير مكتملة", "Company or branch details are missing"));
        const [settings, posSession] = await Promise.all([
          repo.cloudPosSettings(companyId),
          api.getCurrentPosSession().catch(() => null),
        ]);
        const warehouses = await repo.cloudWarehouses();
        const warehouse = warehouses.find((row: any) => row.branchId === branchId && row.isActive !== false);
        if (billingLines.some((line) => line.itemType === "stock") && !warehouse?.id) {
          throw new Error(t("لا يوجد مخزن نشط للفرع؛ لا يمكن ترحيل فاتورة أصناف مخزنية.", "No active warehouse is available for this branch."));
        }
        const cashBoxId = Number(posSession?.cashBoxId) || Number(settings?.posCashCashBoxId) || null;
        const bankAccountId = Number(settings?.posCardBankAccountId) || null;
        if (method === "cash" && !cashBoxId) throw new Error(t("حدد خزنة نقطة البيع من إعدادات الشركة أولاً", "Configure the POS cash box first"));
        if (method === "card" && !bankAccountId) throw new Error(t("حدد حساب البنك لبطاقات نقطة البيع أولاً", "Configure the POS card bank account first"));
        const totals = calculateRestaurantInvoiceTotals(billingLines);
        const created = await repo.createCloudInvoice({
          clientRequestId: `restaurant-order-${activeOrder.id}`,
          invoiceDate: new Date().toISOString().slice(0, 10),
          customerId: linkedCustomer?.cloudId ?? null,
          branchId,
          paymentType: method === "cash" ? "cash" : "bank",
          cashBoxId: method === "cash" ? cashBoxId : null,
          bankAccountId: method === "card" ? bankAccountId : null,
          subtotal: totals.subtotal, vatAmount: totals.vat, discountAmount: 0,
          totalAmount: totals.total, priceIncludesVat: true,
          notes: `${t("طلب مطعم", "Restaurant order")} ${activeOrder.orderNumber} — ${channelLabel(activeOrder.channel, language)}`,
          posSessionId: posSessionId ?? null,
          lines: billingLines.map((line) => ({
            itemId: line.cloudItemId!,
            itemName: line.nameAr,
            warehouseId: line.itemType === "stock" ? Number(warehouse?.id) : null,
            qty: line.qty, unitPrice: line.grossUnitPrice, discount: 0,
            vatRate: Number(line.vatRate ?? 0), lineTotal: Number((line.grossUnitPrice * line.qty).toFixed(2)),
          })),
        });
        let invoice = created;
        if (invoice.status !== "posted") invoice = await repo.postCloudInvoice(Number(invoice.id));
        if (invoice.status !== "posted") throw new Error(t("لم تُرحّل الفاتورة؛ ظل الطلب مفتوحاً لإعادة المحاولة.", "Invoice was not posted; the order remains open."));
        await repo.cloudBillOrder(activeOrder.id, { salesInvoiceId: Number(invoice.id), customerId: linkedCustomer?.cloudId ?? null });
        await printRestaurantReceipt(activeOrder, billingLines, totals, method, companyName, language).catch(() => { printerFailed = true; });
        setNotice(t(
          `تم ترحيل الفاتورة وربطها بطلب المطعم.${printerFailed ? " تعذرت الطباعة؛ الفاتورة محفوظة." : ""}`,
          `Invoice posted and linked to the order.${printerFailed ? " Printing failed; the invoice is saved." : ""}`,
        ));
      }
      setActiveOrder(null);
      setBillingCustomer(null); setBillingCustomerName("");
      await refresh(false);
    } catch (e: any) {
      if (appliedStock.length) {
        for (const applied of appliedStock) await adjustStockShared(applied.itemId, applied.qty).catch(() => null);
      }
      setError(e?.message ?? t("تعذر إصدار فاتورة المطعم", "Could not bill the restaurant order"));
    } finally { setBusy(false); }
  }

  async function openOnlineTools() {
    if (standalone) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const qr = await repo.listQrRequests();
      setQrRequests(qr);
      let connected: any[] = [];
      try {
        connected = await repo.listDeliveryIntegrations();
        setDeliveryIntegrationError("");
      } catch (e: any) {
        setDeliveryIntegrationError(e?.message ?? t("عرض تكاملات التوصيل متاح لمسؤول الشركة فقط", "Delivery integrations are visible to company admins only"));
      }
      setIntegrations(connected);
      const firstId = String(connected.find((row) => String(row.id) === selectedIntegrationId)?.id ?? connected[0]?.id ?? "");
      setSelectedIntegrationId(firstId);
      if (firstId) {
        try { setProviderOrders(await repo.listDeliveryOrders(Number(firstId))); }
        catch (e: any) { setProviderOrders([]); setDeliveryIntegrationError(e?.message ?? ""); }
      } else setProviderOrders([]);
    } catch (e: any) { setError(e?.message ?? t("تعذر تحميل الطلبات المتصلة", "Could not load connected orders")); }
    finally { setBusy(false); }
  }

  useEffect(() => { if (isActive && tab === "online" && !standalone) void openOnlineTools(); }, [tab, standalone, isActive]);

  function tableLabel(id?: number | null) {
    const found = tables.find((table) => table.id === id);
    return found ? `${language === "en" ? found.nameEn || found.nameAr || found.code : found.nameAr || found.code} (${found.code})` : String(id ?? "—");
  }

  const renderOrderEditor = () => activeOrder ? (
    <section style={{ ...cardStyle, display: "grid", gridTemplateColumns: "minmax(0,1.35fr) minmax(270px,.8fr)", gap: 14 }}>
      <div>
        <div style={sectionTitle}>
          <div><b>{t("الطلب", "Order")} {activeOrder.orderNumber}</b><div style={subText}>{channelLabel(activeOrder.channel, language)}{activeOrder.tableId ? ` · ${tableLabel(activeOrder.tableId)}` : ""}</div></div>
          <button style={secondaryButton} onClick={() => setActiveOrder(null)}>{t("إغلاق", "Close")}</button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "10px 0" }}>
          {categories.map((category) => <button key={category.id} style={chip(activeCategory === category.id)} onClick={() => setActiveCategory(activeCategory === category.id ? null : category.id)}>{language === "en" ? category.nameEn || category.nameAr : category.nameAr}</button>)}
          <input style={{ ...baseInput, maxWidth: 220 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("بحث في قائمة الطعام", "Search menu")} />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 8, marginBottom: 14 }}>
          {activeMenu.map((item) => <button key={item.id} style={menuCard} disabled={busy} onClick={() => void addOrChooseModifiers(item)}>
            <b>{language === "en" ? item.nameEn || item.nameAr : item.nameAr}</b>
            <span>{Number(item.price).toFixed(2)}</span>
            {item.kitchenStation && <small>{item.kitchenStation}</small>}
          </button>)}
          {activeMenu.length === 0 && <div style={emptyStyle}>{t("لا توجد أصناف ظاهرة في هذا القسم", "No visible menu items in this category")}</div>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={primaryButton} disabled={busy || ["billed", "cancelled"].includes(activeOrder.status) || !activeOrder.items.some((line) => !line.sentAt && line.status === "pending")} onClick={() => void sendKitchen()}>{t("إرسال الأصناف الجديدة للمطبخ", "Send new items to kitchen")}</button>
          <button style={secondaryButton} disabled={busy || ["billed", "cancelled"].includes(activeOrder.status)} onClick={() => void withBusy(async () => {
            await repo.cancelOrder(activeOrder.id);
            setActiveOrder(null);
          }, t("تم إلغاء الطلب", "Order cancelled"), false)}>{t("إلغاء الطلب", "Cancel order")}</button>
        </div>
        <TableOps activeOrder={activeOrder} tables={freeTables} orders={openOrders} targetTableId={targetTableId} setTargetTableId={setTargetTableId} targetOrderId={targetOrderId} setTargetOrderId={setTargetOrderId} splitIds={splitIds} setSplitIds={setSplitIds} language={language} run={(input) => void withBusy(async () => {
          const result = await repo.tableOperation(activeOrder.id, input) as any;
          const nextId = Number(result?.activeOrderId ?? result?.activeOrder?.id ?? result?.id ?? activeOrder.id);
          const refreshed = await repo.getOrder(nextId).catch(() => null);
          setActiveOrder(refreshed);
        }, t("تم تحديث الطلب والطاولة", "Order/table updated"), false)} text={t} />
      </div>
      <div>
        <h3 style={{ marginTop: 0 }}>{t("أصناف الطلب", "Order lines")}</h3>
        <CustomerSearchInput customers={customers} value={billingCustomerName} language={language}
          placeholder={t("ربط الطلب بعميل (اختياري)", "Link this order to a customer (optional)")}
          onChange={(value) => { setBillingCustomerName(value); setBillingCustomer(null); }}
          onSelect={(customer) => { setBillingCustomer(customer); setBillingCustomerName(customer.nameAr); }} text={t} />
        {(activeOrder.items ?? []).map((line) => <OrderLineRow key={line.id} line={line} busy={busy} language={language}
          label={language === "en" ? menu.find((item) => item.id === line.menuItemId)?.nameEn || line.nameSnapshot : line.nameSnapshot} text={t}
          onQty={(qty) => void withBusy(async () => setActiveOrder(await repo.updateItem(activeOrder.id, line.id, { qty, notes: line.notes ?? "" }) as RestaurantOrder))}
          onRemove={() => void withBusy(async () => setActiveOrder(await repo.removeItem(activeOrder.id, line.id) as RestaurantOrder))} />)}
        <div style={totalBox}>
          <div>{t("الحالة", "Status")}: <b>{statusLabel(activeOrder.status, language)}</b></div>
          <div>{t("الإجمالي التقديري", "Estimated total")}: <b>{Number(activeOrder.total ?? activeOrder.totalAmount ?? 0).toFixed(2)}</b></div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button style={primaryButton} disabled={busy || ["billed", "cancelled"].includes(activeOrder.status)} onClick={() => void billOrder("cash")}>{t("تحصيل نقدي", "Cash")}</button>
            <button style={secondaryButton} disabled={busy || ["billed", "cancelled"].includes(activeOrder.status)} onClick={() => void billOrder("card")}>{t("تحصيل بطاقة", "Card")}</button>
          </div>
        </div>
      </div>
    </section>
  ) : null;

  return (
    <div dir={language === "ar" ? "rtl" : "ltr"} style={pageStyle}>
      <header style={headerStyle}>
        <div>
          <div style={{ fontSize: 22, fontWeight: 850 }}>{t("نقاط بيع المطاعم", "Restaurant POS")}</div>
          <div style={subText}>{standalone ? t("تشغيل محلي · يدعم مشاركة قاعدة البيانات عبر LAN", "Standalone · shared over the local LAN host") : t("متصل بخدمات المطاعم الموجودة", "Connected to existing restaurant services")} · {companyName}</div>
        </div>
        <button style={secondaryButton} onClick={() => void refresh()} disabled={busy}>{t("تحديث", "Refresh")}</button>
      </header>
      <div style={modeNotice}>
        {standalone
          ? t("الطلبات والطاولات محفوظة على هذا الجهاز أو مضيف الشبكة. QR العام وموفرو التوصيل الخارجيون لا يعملون دون اتصال.", "Restaurant records stay on this device or the LAN host. Public QR and external delivery providers need internet.")
          : t("الطلبات تستخدم خدمة المطعم السحابية؛ إصدار الفاتورة يحتاج اتصالاً بالخادم.", "Orders use cloud restaurant services; invoice posting requires server connectivity.")}
      </div>
      <nav style={tabBar}>
        {([
          ["floor", t("الصالة والطاولات", "Floor & tables")],
          ["service", t("السفري والتوصيل", "Takeaway & delivery")],
          ["kitchen", t("المطبخ", "Kitchen")],
          ["reservations", t("الحجوزات والانتظار", "Reservations")],
          ...(standalone && !isAdmin ? [] : [["setup", t("إعداد المطعم", "Restaurant setup")] as [Tab, string]]),
          ...(!standalone ? [["online", t("QR وطلبات التوصيل", "QR & delivery orders")] as [Tab, string]] : []),
          ["reports", t("ملخص التشغيل", "Operations summary")],
        ] as Array<[Tab, string]>).map(([id, label]) =>
          <button key={id} style={tabButton(tab === id)} onClick={() => setTab(id)}>{label}</button>)}
      </nav>
      {!!error && <div style={errorBox}>{error}</div>}
      {!!notice && <div style={successBox}>{notice}</div>}
      {loading ? <div style={emptyStyle}>{t("جار تحميل بيانات المطعم…", "Loading restaurant data…")}</div> : <>
        {tab === "floor" && <section style={cardStyle}>
          <div style={sectionTitle}><h2 style={{ margin: 0 }}>{t("طاولات الفرع", "Branch tables")}</h2><span style={subText}>{tables.length} {t("طاولة", "tables")}</span></div>
          {!branchId && !standalone && <div style={warningBox}>{t("لا يوجد فرع محدد في جلسة الكاشير.", "No branch is selected for this cashier session.")}</div>}
          {!tables.length ? <div style={emptyStyle}>{t("لا توجد طاولات. أضفها من إعداد المطعم.", "No tables yet. Add tables in Restaurant setup.")}</div> :
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 10 }}>
              {tables.filter((table) => table.isActive !== false && (!branchId || table.branchId === branchId)).map((table) =>
                <button key={table.id} style={tableCard(table.status)} disabled={busy} onClick={() => void openTable(table)}>
                  <strong style={{ fontSize: 17 }}>{language === "en" ? table.nameEn || table.nameAr || table.code : table.nameAr || table.code}</strong>
                  <span>{table.area || t("الصالة", "Dining room")} · {t("سعة", "Seats")} {table.capacity ?? 0}</span>
                  <b>{table.status === "free" ? t("متاحة", "Available") : table.status === "reserved" ? t("محجوزة", "Reserved") : t("مشغولة", "Occupied")}</b>
                  {table.currentOrderId && <small>{t("طلب", "Order")} {table.currentOrderId}</small>}
                </button>)}
            </div>}
        </section>}

        {tab === "service" && <section style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>{t("طلبات خارج الصالة", "Off-premise orders")}</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(230px,1fr))", gap: 12, marginBottom: 18 }}>
            <div style={subCard}>
              <h3>{t("بدء طلب سفري", "Start takeaway")}</h3>
              <CustomerSearchInput customers={customers} value={customerName} language={language}
                placeholder={t("اسم العميل (اختياري)", "Customer name (optional)")}
                onChange={(value) => { setCustomerName(value); setSelectedCustomer(null); }}
                onSelect={(customer) => { setSelectedCustomer(customer); setCustomerName(customer.nameAr); setCustomerPhone(customer.phone ?? ""); }} text={t} />
              <button style={{ ...primaryButton, marginTop: 8 }} disabled={busy || !branchId} onClick={() => void withBusy(() => createServiceOrder("takeaway"), undefined, false)}>{t("إنشاء طلب سفري", "Create takeaway order")}</button>
            </div>
            <div style={subCard}>
              <h3>{t("بدء طلب توصيل", "Start delivery")}</h3>
              <CustomerSearchInput customers={customers} value={customerName} language={language}
                placeholder={t("اسم العميل", "Customer name")}
                onChange={(value) => { setCustomerName(value); setSelectedCustomer(null); }}
                onSelect={(customer) => { setSelectedCustomer(customer); setCustomerName(customer.nameAr); setCustomerPhone(customer.phone ?? ""); }} text={t} />
              <input style={{ ...baseInput, marginTop: 7 }} placeholder={t("رقم الهاتف", "Phone")} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
              <input style={{ ...baseInput, marginTop: 7 }} placeholder={t("عنوان التوصيل", "Delivery address")} value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} />
              <button style={{ ...primaryButton, marginTop: 8 }} disabled={busy || !branchId} onClick={() => void withBusy(() => createServiceOrder("delivery"), undefined, false)}>{t("إنشاء طلب توصيل", "Create delivery order")}</button>
            </div>
          </div>
          <div style={listGrid}>
            {openOrders.filter((order) => order.channel !== "dine_in").map((order) => <button key={order.id} style={listCard} onClick={() => void openExistingOrder(order.id)}>
              <b>{order.orderNumber} · {channelLabel(order.channel, language)}</b>
              <span>{order.customerName || t("عميل نقدي", "Walk-in")}{order.customerPhone ? ` · ${order.customerPhone}` : ""}</span>
              <span>{statusLabel(order.status, language)} · {Number(order.total ?? order.totalAmount ?? 0).toFixed(2)}</span>
            </button>)}
            {!openOrders.some((order) => order.channel !== "dine_in") && <div style={emptyStyle}>{t("لا توجد طلبات سفري أو توصيل مفتوحة", "No open takeaway or delivery orders")}</div>}
          </div>
        </section>}

         {tab === "kitchen" && <KitchenPanel repo={repo} stations={stations} menu={menu} language={language} text={t} refresh={refresh} setError={setError} isActive={isActive} />}

        {tab === "reservations" && <section style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>{t("الحجوزات وقائمة الانتظار", "Reservations & waitlist")}</h2>
          <p style={subText}>{t("هذه سجلات تنظيمية فقط؛ لا تنشئ طلب مطبخ أو فاتورة أو حركة مخزون.", "These records do not create kitchen tickets, invoices, or stock movements.")}</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 8, marginBottom: 14 }}>
             <CustomerSearchInput customers={customers} value={resName} language={language}
               placeholder={t("اسم العميل", "Customer name")}
               onChange={(value) => setResName(value)}
               onSelect={(customer) => { setResName(customer.nameAr); setResPhone(customer.phone ?? ""); }} text={t} />
            <input style={baseInput} value={resPhone} onChange={(e) => setResPhone(e.target.value)} placeholder={t("الهاتف", "Phone")} />
             <input style={baseInput} type="number" min="1" max="50" value={resGuests} onChange={(e) => setResGuests(e.target.value)} aria-label={t("عدد الضيوف", "Guest count")} />
            <input style={baseInput} type="datetime-local" value={resDate} onChange={(e) => setResDate(e.target.value)} />
            <select style={baseInput} value={resTableId} onChange={(e) => setResTableId(e.target.value)}>
              <option value="">{t("بدون طاولة / انتظار", "No table / waitlist")}</option>
              {tables.filter((table) => table.status === "free").map((table) => <option key={table.id} value={table.id}>{language === "en" ? table.nameEn || table.nameAr || table.code : table.nameAr || table.code}</option>)}
            </select>
             <button style={primaryButton} disabled={busy || !resName.trim() || !branchId || (!!resTableId && !resDate)} onClick={() => void withBusy(async () => {
               const guestCount = Number(resGuests);
               if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) throw new Error(t("عدد الضيوف يجب أن يكون من 1 إلى 50", "Guest count must be from 1 to 50"));
               const scheduledAt = resDate ? new Date(resDate) : null;
               if (resTableId && !scheduledAt) throw new Error(t("اختر موعد الحجز", "Choose a reservation time"));
               if (resTableId && scheduledAt) {
                 const start = scheduledAt.getTime(), end = start + 90 * 60_000;
                 const overlaps = reservations.some((existing) => {
                   if (Number(existing.tableId) !== Number(resTableId) || !["booked", "confirmed"].includes(existing.status)) return false;
                   if (!existing.scheduledAt) return false;
                   const otherStart = new Date(existing.scheduledAt).getTime();
                   const otherEnd = otherStart + Number(existing.durationMinutes ?? 90) * 60_000;
                   return start < otherEnd && end > otherStart;
                 });
                 if (overlaps) throw new Error(t("الطاولة محجوزة في هذا الموعد", "This table is already reserved at that time"));
               }
              await repo.createReservation({
                branchId, kind: resTableId ? "reservation" : "waitlist",
                 tableId: resTableId ? Number(resTableId) : null, customerName: resName.trim(),
                 customerPhone: resPhone.trim() || undefined, guestCount, durationMinutes: 90,
                 scheduledAt: scheduledAt?.toISOString(), status: "booked",
              });
              setResName(""); setResPhone(""); setResDate(""); setResTableId("");
            }, t("تم تسجيل الحجز", "Reservation saved"))}>{t("إضافة", "Add")}</button>
          </div>
          <div style={listGrid}>
            {reservations.map((res) => <div key={res.id} style={listCard}>
              <b>{res.customerName} · {res.kind === "waitlist" ? t("انتظار", "Waitlist") : t("حجز", "Reservation")}</b>
              <span>{res.customerPhone || "—"} · {res.guestCount} {t("ضيوف", "guests")}</span>
              <span>{res.scheduledAt ? new Date(res.scheduledAt).toLocaleString(language) : t("بدون موعد", "No time selected")} · {tableLabel(res.tableId)}</span>
              <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                {["booked", "confirmed", "waiting"].includes(res.status) && <button style={secondaryButton} onClick={() => void withBusy(() => repo.updateReservationStatus(res, "seated"))}>{t("تم التسكين", "Seat")}</button>}
                {["booked", "confirmed", "waiting"].includes(res.status) && <button style={secondaryButton} onClick={() => void withBusy(() => repo.updateReservationStatus(res, "cancelled"))}>{t("إلغاء", "Cancel")}</button>}
                {["booked", "confirmed"].includes(res.status) && <button style={secondaryButton} onClick={() => void withBusy(() => repo.updateReservationStatus(res, "no_show"))}>{t("لم يحضر", "No-show")}</button>}
                <b style={subText}>{statusLabel(res.status as any, language)}</b>
              </div>
            </div>)}
            {!reservations.length && <div style={emptyStyle}>{t("لا توجد حجوزات أو أسماء انتظار", "No reservations or waitlist entries")}</div>}
          </div>
        </section>}

        {tab === "setup" && (!standalone || isAdmin) && <section style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>{t("إعداد المطعم", "Restaurant setup")}</h2>
          {standalone && <div style={warningBox}>{t("يتم حفظ القائمة والطاولات داخل قاعدة SQLite المشتركة. اربط كل طبق بصنف موجود؛ لا ينشئ هذا الإعداد أصناف مخزون جديدة.", "Menu and tables are stored in shared SQLite. Link each dish to an existing catalog item; this setup does not create stock items.")}</div>}
          <div style={setupGrid}>
            <form style={subCard} onSubmit={(e) => { e.preventDefault(); void saveMaster("table", {
              ...tableForm, branchId: branchId ?? 1, capacity: Math.max(1, Number(tableForm.capacity) || 1), isActive: true,
            }, () => setTableForm({ code: "", nameAr: "", nameEn: "", area: "", capacity: "4" })); }}>
              <h3>{editKind === "table" ? t("تعديل طاولة", "Edit table") : t("إضافة طاولة", "Add table")}</h3>
              <input style={baseInput} required placeholder={t("كود الطاولة", "Table code")} value={tableForm.code} onChange={(e) => setTableForm({ ...tableForm, code: e.target.value })} />
              <input style={{ ...baseInput, marginTop: 7 }} required placeholder={t("الاسم بالعربية", "Arabic name")} value={tableForm.nameAr} onChange={(e) => setTableForm({ ...tableForm, nameAr: e.target.value })} />
              <input style={{ ...baseInput, marginTop: 7 }} placeholder={t("الاسم بالإنجليزية", "English name")} value={tableForm.nameEn} onChange={(e) => setTableForm({ ...tableForm, nameEn: e.target.value })} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 90px", gap: 7, marginTop: 7 }}>
                <input style={baseInput} placeholder={t("المنطقة", "Area")} value={tableForm.area} onChange={(e) => setTableForm({ ...tableForm, area: e.target.value })} />
                <input style={baseInput} type="number" min="1" value={tableForm.capacity} onChange={(e) => setTableForm({ ...tableForm, capacity: e.target.value })} />
              </div>
              <button style={{ ...primaryButton, marginTop: 8 }} disabled={busy}>{t("حفظ الطاولة", "Save table")}</button>
            </form>
            <form style={subCard} onSubmit={(e) => { e.preventDefault(); void saveMaster("category", { ...categoryForm, sortOrder: categories.length, isActive: true }, () => setCategoryForm({ code: "", nameAr: "", nameEn: "" })); }}>
              <h3>{t("إضافة قسم قائمة", "Add menu category")}</h3>
              <input style={baseInput} required placeholder={t("الكود", "Code")} value={categoryForm.code} onChange={(e) => setCategoryForm({ ...categoryForm, code: e.target.value })} />
              <input style={{ ...baseInput, marginTop: 7 }} required placeholder={t("الاسم بالعربية", "Arabic name")} value={categoryForm.nameAr} onChange={(e) => setCategoryForm({ ...categoryForm, nameAr: e.target.value })} />
              <input style={{ ...baseInput, marginTop: 7 }} placeholder={t("الاسم بالإنجليزية", "English name")} value={categoryForm.nameEn} onChange={(e) => setCategoryForm({ ...categoryForm, nameEn: e.target.value })} />
              <button style={{ ...primaryButton, marginTop: 8 }} disabled={busy}>{t("حفظ القسم", "Save category")}</button>
            </form>
            <form style={subCard} onSubmit={(e) => {
              e.preventDefault();
              const linked = catalog.find((item) => String(item.id) === menuForm.itemId);
              const itemId = linked?.id ?? null;
              if (!itemId) { setError(t("الصنف غير موجود في دليل النظام أو لم يتم سحبه من السحابة", "Linked catalog item is missing or has not been pulled")); return; }
              let modifierGroups: RestaurantModifierGroup[] = standalone
                ? itemModifiersForRestaurant(linked, catalog)
                : [];
              if (!modifierGroups.length && menuForm.modifiersJson.trim()) {
                try { modifierGroups = JSON.parse(menuForm.modifiersJson); }
                catch { setError(t("تنسيق الإضافات يجب أن يكون JSON صحيحاً", "Modifier groups must be valid JSON")); return; }
              }
              void saveMaster("menuItem", {
                code: menuForm.code, nameAr: menuForm.nameAr, nameEn: menuForm.nameEn,
                categoryId: Number(menuForm.categoryId), itemId, price: Number(menuForm.price),
                vatIncluded: true, isActive: true, showInPos: true,
                kitchenStation: menuForm.station || null, modifierGroups,
              }, () => setMenuForm({ code: "", nameAr: "", nameEn: "", categoryId: "", itemId: "", price: "", station: "", modifiersJson: "" }));
            }}>
              <h3>{editKind === "menuItem" ? t("تعديل صنف القائمة", "Edit menu item") : t("ربط صنف بالقائمة", "Link catalog item to menu")}</h3>
              <div style={twoCols}>
                <input style={baseInput} required placeholder={t("الكود", "Code")} value={menuForm.code} onChange={(e) => setMenuForm({ ...menuForm, code: e.target.value })} />
                <input style={baseInput} required placeholder={t("السعر", "Menu price")} type="number" min="0" step="0.01" value={menuForm.price} onChange={(e) => setMenuForm({ ...menuForm, price: e.target.value })} />
              </div>
              <div style={{ ...twoCols, marginTop: 7 }}>
                <input style={baseInput} required placeholder={t("الاسم بالعربية", "Arabic name")} value={menuForm.nameAr} onChange={(e) => setMenuForm({ ...menuForm, nameAr: e.target.value })} />
                <input style={baseInput} placeholder={t("الاسم بالإنجليزية", "English name")} value={menuForm.nameEn} onChange={(e) => setMenuForm({ ...menuForm, nameEn: e.target.value })} />
              </div>
              <div style={{ ...twoCols, marginTop: 7 }}>
                <select required style={baseInput} value={menuForm.categoryId} onChange={(e) => setMenuForm({ ...menuForm, categoryId: e.target.value })}><option value="">{t("اختر القسم", "Choose category")}</option>{categories.map((cat) => <option value={cat.id} key={cat.id}>{language === "en" ? cat.nameEn || cat.nameAr : cat.nameAr}</option>)}</select>
                 <select data-testid="select-restaurant-linked-item" required style={baseInput} value={menuForm.itemId} onChange={(e) => {
                   const selectedId = e.target.value;
                   const linked = catalog.find((item) => String(item.id) === selectedId);
                   const localModifiers = standalone ? itemModifiersForRestaurant(linked, catalog) : [];
                   setMenuForm({
                     ...menuForm,
                     itemId: selectedId,
                     ...(localModifiers.length ? { modifiersJson: JSON.stringify(localModifiers) } : {}),
                   });
                 }}><option value="">{t("اربط بصنف حالي", "Link existing item")}</option>{catalog.filter((item) => !item.nature || ["stock", "service"].includes(item.nature)).map((item) => <option value={item.id} key={item.id}>{language === "en" ? item.nameEn || item.nameAr : item.nameAr} · {item.code || item.id}</option>)}</select>
              </div>
              <select style={{ ...baseInput, marginTop: 7 }} value={menuForm.station} onChange={(e) => setMenuForm({ ...menuForm, station: e.target.value })}><option value="">{t("بدون محطة محددة", "No kitchen station")}</option>{stations.map((station) => <option key={station.id} value={station.stationKey}>{language === "en" ? station.nameEn || station.nameAr : station.nameAr}</option>)}</select>
              {standalone ? (
                <div data-testid="text-restaurant-addons-source" style={{ marginTop: 8, padding: 10, borderRadius: 7, background: "#f1f5f9", color: "#475569", fontSize: 13 }}>
                  {t("تأتي الإضافات من إعدادات الصنف المرتبط. أضف الأصناف الإضافية من تبويب «إضافات وخيارات المطعم» في شاشة الأصناف.", "Add-ons come from the linked item's Restaurant modifiers tab. Configure linked catalog items there.")}
                </div>
              ) : (
                <textarea style={{ ...baseInput, minHeight: 80, marginTop: 7, fontFamily: "monospace" }} placeholder={t('الإضافات JSON (اختياري)، مثال: [{"id":"size","nameAr":"الحجم","minSelections":1,"maxSelections":1,"options":[{"id":"large","nameAr":"كبير","price":5}]}]', 'Optional modifier groups JSON')} value={menuForm.modifiersJson} onChange={(e) => setMenuForm({ ...menuForm, modifiersJson: e.target.value })} />
              )}
              <button style={{ ...primaryButton, marginTop: 8 }} disabled={busy || !categories.length}>{t("حفظ صنف القائمة", "Save menu item")}</button>
            </form>
            <form style={subCard} onSubmit={(e) => { e.preventDefault(); void saveMaster("station", { ...stationForm, stationKey: stationForm.stationKey || stationForm.nameAr.trim().toLowerCase().replace(/\s+/g, "-"), isActive: true }, () => setStationForm({ stationKey: "", nameAr: "", nameEn: "" })); }}>
              <h3>{editKind === "station" ? t("تعديل محطة المطبخ", "Edit kitchen station") : t("إضافة محطة مطبخ", "Add kitchen station")}</h3>
              <input style={baseInput} required placeholder={t("اسم المحطة بالعربية", "Arabic station name")} value={stationForm.nameAr} onChange={(e) => setStationForm({ ...stationForm, nameAr: e.target.value })} />
              <input style={{ ...baseInput, marginTop: 7 }} placeholder={t("اسم المحطة بالإنجليزية", "English station name")} value={stationForm.nameEn} onChange={(e) => setStationForm({ ...stationForm, nameEn: e.target.value })} />
              <button style={{ ...primaryButton, marginTop: 8 }} disabled={busy}>{t("حفظ المحطة", "Save station")}</button>
            </form>
          </div>
          {editKind && <button style={{ ...secondaryButton, marginTop: 10 }} onClick={() => { setEditKind(null); setEditId(null); }}>{t("إلغاء التعديل", "Cancel edit")}</button>}
          <div style={{ ...subCard, marginTop: 12 }}>
            <h3>{t("طابعة كل محطة مطبخ", "Kitchen printer per station")}</h3>
            {!availablePrinters.length && <p style={subText}>{t("لا توجد طابعات ظاهرة في ويندوز. يمكن استخدام الطابعة الافتراضية من إعدادات الأجهزة.", "No Windows printers were detected. The default peripheral printer can still be used.")}</p>}
            {stations.map((station) => <label key={station.id} style={{ display: "grid", gridTemplateColumns: "minmax(130px,1fr) minmax(180px,2fr)", alignItems: "center", gap: 8, margin: "8px 0" }}>
              <span>{language === "en" ? station.nameEn || station.nameAr : station.nameAr}</span>
              <select style={baseInput} value={kitchenPrinters[station.stationKey] ?? ""} onChange={(event) => {
                const value = event.target.value;
                localStorage.setItem(`pos_desktop_restaurant_printer_${station.stationKey}`, value);
                setKitchenPrinters((previous) => ({ ...previous, [station.stationKey]: value }));
              }}>
                <option value="">{t("استخدم الطابعة الافتراضية", "Use default POS printer")}</option>
                {availablePrinters.map((printer) => <option key={printer} value={printer}>{printer}</option>)}
              </select>
            </label>)}
          </div>
          <div style={setupGrid}>
            <SetupList title={t("الطاولات", "Tables")} rows={tables} label={(row: RestaurantTable) => `${row.code} · ${language === "en" ? row.nameEn || row.nameAr : row.nameAr} · ${row.area || "—"}`} onEdit={(row) => editMaster("table", row)} onDelete={(row) => void withBusy(() => repo.saveMaster("table", { ...row, isActive: false }))} text={t} />
            <SetupList title={t("الأقسام", "Categories")} rows={categories} label={(row: RestaurantCategory) => `${row.code} · ${language === "en" ? row.nameEn || row.nameAr : row.nameAr}`} onEdit={(row) => editMaster("category", row)} onDelete={(row) => void withBusy(() => repo.saveMaster("category", { ...row, isActive: false }))} text={t} />
            <SetupList title={t("أصناف القائمة", "Menu items")} rows={menu} label={(row: RestaurantMenuItem) => `${row.code} · ${language === "en" ? row.nameEn || row.nameAr : row.nameAr} · ${Number(row.price).toFixed(2)}`} onEdit={(row) => editMaster("menuItem", row)} onDelete={(row) => void withBusy(() => repo.saveMaster("menuItem", { ...row, isActive: false }))} text={t} />
            <SetupList title={t("محطات المطبخ", "Kitchen stations")} rows={stations} label={(row: RestaurantStation) => language === "en" ? row.nameEn || row.nameAr : row.nameAr} onEdit={(row) => editMaster("station", row)} onDelete={(row) => void withBusy(() => repo.saveMaster("station", { ...row, isActive: false }))} text={t} />
          </div>
          {!standalone && <div style={subText}>{t("تظهر إدارة صلاحيات المطعم وإعدادات التكامل الخارجي من خدمات الويب الحالية؛ يتحقق الخادم من صلاحية الكاشير عند كل حفظ.", "Cloud changes use existing restaurant endpoints and their server-side cashier permissions.")}</div>}
        </section>}

        {tab === "online" && !standalone && <section style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>{t("طلبات QR وموفرو التوصيل", "QR and delivery providers")}</h2>
          <div style={subText}>{t("تحتاج هذه الوظائف إلى اتصال بالخادم. تُقبل الطلبات بعد مراجعتها من الموظف، ولا تُفوّت تلقائياً.", "These tools need the server. Staff review orders before accepting them.")}</div>
          <h3>{t("طلبات QR بانتظار المراجعة", "QR requests awaiting review")}</h3>
          <div style={listGrid}>
            {qrRequests.filter((row) => row.status === "pending").map((row) => <div key={row.id} style={listCard}>
              <b>{row.requestNumber || `QR-${row.id}`} · {tableLabel(row.tableId)}</b>
              <span>{(row.items ?? []).map((item: any) => `${item.qty}× ${item.nameSnapshot}`).join("، ")}</span>
              <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                <button style={primaryButton} onClick={() => void withBusy(async () => { await repo.acceptQrRequest(row.id); await openOnlineTools(); }, t("تم قبول الطلب", "Request accepted"))}>{t("قبول", "Accept")}</button>
                <button style={secondaryButton} onClick={() => {
                  const reason = window.prompt(t("سبب رفض طلب QR", "Reason for rejecting QR order"));
                  if (reason && reason.trim().length >= 3) void withBusy(async () => { await repo.rejectQrRequest(row.id, reason.trim()); await openOnlineTools(); });
                }}>{t("رفض", "Reject")}</button>
              </div>
            </div>)}
            {!qrRequests.some((row) => row.status === "pending") && <div style={emptyStyle}>{t("لا توجد طلبات QR معلقة", "No pending QR requests")}</div>}
          </div>
          <h3>{t("الطلبات من موفر التوصيل", "External delivery orders")}</h3>
          {deliveryIntegrationError ? <div style={warningBox}>{deliveryIntegrationError}</div> : !integrations.length ? <div style={emptyStyle}>{t("لا يوجد تكامل توصيل مُعدّ لهذه الشركة.", "No delivery provider is configured for this company.")}</div> : <>
            <select style={{ ...baseInput, maxWidth: 350 }} value={selectedIntegrationId} onChange={(e) => {
              setSelectedIntegrationId(e.target.value);
              if (e.target.value) void repo.listDeliveryOrders(Number(e.target.value)).then(setProviderOrders).catch((err) => setError(err.message));
            }}>{integrations.map((integration) => <option key={integration.id} value={integration.id}>{integration.vendorId || integration.chainId || integration.id}</option>)}</select>
            <div style={listGrid}>
              {providerOrders.map((order: any) => <div key={order.id} style={listCard}>
                <b>{order.externalOrderId || order.id} · {order.status}</b>
                <span>{order.customerName || "—"} · {order.customerPhone || "—"}</span>
                <span>{order.total ?? order.totalAmount ?? "—"}</span>
                {!order.posOrderId && <button style={{ ...primaryButton, marginTop: 7 }} onClick={() => void withBusy(async () => { await repo.acceptDeliveryOrder(Number(selectedIntegrationId), Number(order.id)); await openOnlineTools(); }, t("تم قبول طلب التوصيل", "Delivery order accepted"))}>{t("قبول الطلب", "Accept order")}</button>}
              </div>)}
              {!providerOrders.length && <div style={emptyStyle}>{t("لا توجد طلبات خارجية جديدة", "No new external orders")}</div>}
            </div>
          </>}
          <h3>{t("QR الطاولات", "Table QR")}</h3>
          <div style={listGrid}>
            {tables.map((table) => <div key={table.id} style={listCard}>
              <b>{table.nameAr} · {table.code}</b>
              <div style={{ display: "flex", gap: 6, marginTop: 7 }}>
                <button style={secondaryButton} onClick={() => void withBusy(async () => {
                  const result = await repo.createTableQrToken(table.id);
                  const token = (result as any)?.token;
                  if (!token) throw new Error(t("لم يُرجع الخادم رمز QR", "The server did not return a QR token"));
                  const url = repo.publicTableUrl(token);
                  const dataUrl = await QRCode.toDataURL(url, { width: 300, margin: 2, errorCorrectionLevel: "M" });
                  setTableQrPreview({ tableName: language === "en" ? table.nameEn || table.nameAr : table.nameAr, url, dataUrl });
                })}>{t("إنشاء رمز", "Create token")}</button>
                <button style={secondaryButton} onClick={() => void withBusy(() => repo.revokeTableQrToken(table.id))}>{t("إلغاء الرمز", "Revoke token")}</button>
              </div>
            </div>)}
          </div>
        </section>}

        {tab === "reports" && <section style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>{t("ملخص تشغيل المطعم", "Restaurant operations summary")}</h2>
          <div style={statsGrid}>
            <Stat title={t("الطلبات المفتوحة", "Open orders")} value={String(openOrders.length)} />
            <Stat title={t("طاولات متاحة", "Free tables")} value={String(freeTables.length)} />
            <Stat title={t("طلبات قيد المطبخ", "Kitchen orders")} value={String(orders.filter((order) => ["sent", "preparing", "ready"].includes(order.status)).length)} />
            <Stat title={t("حجوزات اليوم", "Today's reservations")} value={String(reservations.filter((row) => row.kind === "reservation" && ["booked", "confirmed"].includes(row.status)).length)} />
          </div>
          <h3>{t("الطلبات المفتوحة حسب القناة", "Open orders by channel")}</h3>
          <div style={listGrid}>
            {(["dine_in", "takeaway", "delivery"] as RestaurantChannel[]).map((kind) => <Stat key={kind} title={channelLabel(kind, language)} value={String(openOrders.filter((order) => order.channel === kind).length)} />)}
          </div>
          <p style={subText}>{t("هذا ملخص تشغيلي للطلبات الحالية؛ تقارير المطعم التفصيلية ومقارنة الفترات تظل متاحة من النظام السحابي.", "This is an operational summary of current orders; detailed restaurant analytics remain in the cloud app.")}</p>
        </section>}
      </>}

      {renderOrderEditor()}
      {modifierTarget && <ModifierDialog item={modifierTarget} choices={modifierChoices} setChoices={setModifierChoices} cancel={() => setModifierTarget(null)} confirm={() => void withBusy(() => addMenuItem(modifierTarget))} text={t} />}
      {tableQrPreview && <div style={overlayStyle}><div style={{ ...dialogStyle, width: "min(420px,100%)", textAlign: "center" }}>
        <div style={sectionTitle}><h2 style={{ margin: 0 }}>{t("رمز QR للطاولة", "Table QR code")}</h2><button style={secondaryButton} onClick={() => setTableQrPreview(null)}>×</button></div>
        <p>{tableQrPreview.tableName}</p>
        <img src={tableQrPreview.dataUrl} alt={t("رمز QR لقائمة الطاولة", "Table menu QR code")} style={{ width: 260, height: 260, maxWidth: "100%" }} />
        <input style={{ ...baseInput, margin: "10px 0" }} readOnly value={tableQrPreview.url} onFocus={(e) => e.currentTarget.select()} />
        <button style={primaryButton} onClick={() => void (async () => {
          try {
            if (!navigator.clipboard) throw new Error("Clipboard access is unavailable");
            await navigator.clipboard.writeText(tableQrPreview.url);
            setNotice(t("تم نسخ رابط القائمة", "Menu link copied"));
          } catch {
            window.prompt(t("انسخ رابط القائمة", "Copy the menu link"), tableQrPreview.url);
          }
        })()}>{t("نسخ الرابط", "Copy link")}</button>
      </div></div>}
    </div>
  );
}

function CustomerSearchInput({
  customers, value, language, placeholder, onChange, onSelect, text,
}: {
  customers: LocalCustomer[]; value: string; language: string; placeholder: string;
  onChange: (value: string) => void; onSelect: (customer: LocalCustomer) => void;
  text: (ar: string, en: string) => string;
}) {
  const query = value.trim().toLocaleLowerCase();
  const matches = query ? customers.filter((customer) =>
    `${customer.nameAr} ${customer.nameEn ?? ""} ${customer.phone ?? ""}`.toLocaleLowerCase().includes(query),
  ).slice(0, 6) : [];
  return <div style={{ position: "relative" }}>
    <input style={baseInput} value={value} placeholder={placeholder} autoComplete="off"
      onChange={(event) => onChange(event.target.value)} />
    {!!matches.length && <div style={{
      position: "absolute", zIndex: 10, top: "calc(100% + 3px)", insetInline: 0, maxHeight: 190,
      overflowY: "auto", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 9,
      boxShadow: "0 8px 20px rgba(15,23,42,.14)",
    }}>
      {matches.map((customer) => <button type="button" key={customer.id} style={{
        display: "block", width: "100%", padding: "9px 11px", border: 0,
        borderBottom: "1px solid #e2e8f0", background: "#fff", textAlign: "start", cursor: "pointer",
      }} onMouseDown={(event) => event.preventDefault()} onClick={() => onSelect(customer)}>
        <b>{language === "en" ? customer.nameEn || customer.nameAr : customer.nameAr}</b>
        <span style={{ display: "block", color: "#64748b", fontSize: 12 }}>{customer.phone || text("بدون هاتف", "No phone")}</span>
      </button>)}
    </div>}
  </div>;
}

function TableOps({
  activeOrder, tables, orders, targetTableId, setTargetTableId, targetOrderId,
  setTargetOrderId, splitIds, setSplitIds, run, text, language,
}: {
  activeOrder: RestaurantOrder; tables: RestaurantTable[]; orders: RestaurantOrder[];
  targetTableId: string; setTargetTableId: (v: string) => void; targetOrderId: string;
  setTargetOrderId: (v: string) => void; splitIds: number[]; setSplitIds: (v: number[]) => void;
  run: (input: Record<string, unknown>) => void; text: (ar: string, en: string) => string; language: string;
}) {
  const [operation, setOperation] = useState<"move" | "merge" | "split">("move");
  return <div style={{ ...subCard, marginTop: 12 }}>
    <b>{text("إدارة الطاولة والطلب", "Table & order operations")}</b>
    <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
      {(["move", "merge", "split"] as const).map((kind) => <button key={kind} style={chip(operation === kind)} onClick={() => setOperation(kind)}>{kind === "move" ? text("نقل", "Move") : kind === "merge" ? text("دمج", "Merge") : text("تقسيم", "Split")}</button>)}
    </div>
    {operation === "merge" ? <select style={{ ...baseInput, marginTop: 8 }} value={targetOrderId} onChange={(e) => setTargetOrderId(e.target.value)}>
      <option value="">{text("اختر طلب صالة مفتوحاً", "Choose an open dine-in order")}</option>
      {orders.filter((order) => order.id !== activeOrder.id && order.channel === "dine_in" && order.status === "open").map((order) => <option key={order.id} value={order.id}>{order.orderNumber} · {order.tableId}</option>)}
    </select> : <select style={{ ...baseInput, marginTop: 8 }} value={targetTableId} onChange={(e) => setTargetTableId(e.target.value)}>
      <option value="">{text("اختر طاولة متاحة", "Choose a free table")}</option>
      {tables.filter((table) => table.id !== activeOrder.tableId).map((table) => <option key={table.id} value={table.id}>{language === "en" ? table.nameEn || table.nameAr || table.code : table.nameAr || table.code}</option>)}
    </select>}
    {operation === "split" && <div style={{ maxHeight: 140, overflow: "auto", marginTop: 8 }}>
      {activeOrder.items.filter((line) => line.status !== "cancelled").map((line) => <label key={line.id} style={{ display: "block", padding: 4 }}>
        <input type="checkbox" checked={splitIds.includes(line.id)} onChange={() => setSplitIds(splitIds.includes(line.id) ? splitIds.filter((id) => id !== line.id) : [...splitIds, line.id])} /> {line.nameSnapshot}
      </label>)}
    </div>}
    <button style={{ ...secondaryButton, marginTop: 8 }} disabled={operation === "merge" ? !targetOrderId : !targetTableId} onClick={() => run(operation === "merge" ? { operation, targetOrderId: Number(targetOrderId) } : operation === "split" ? { operation, targetTableId: Number(targetTableId), itemIds: splitIds } : { operation, targetTableId: Number(targetTableId) })}>{text("تنفيذ", "Apply")}</button>
  </div>;
}

function OrderLineRow({ line, busy, text, label, language, onQty, onRemove }: {
  line: RestaurantOrderLine; busy: boolean; label: string; language: string; text: (ar: string, en: string) => string;
  onQty: (qty: number) => void; onRemove: () => void;
}) {
  const editable = !line.sentAt && line.status === "pending";
  return <div style={lineCard}>
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
      <b>{label}</b><span>{Number(line.total ?? (line.price * line.qty)).toFixed(2)}</span>
    </div>
    <div style={subText}>{statusLabel(line.status, language)}{line.kitchenStation ? ` · ${line.kitchenStation}` : ""}</div>
    {line.modifiers?.length ? <div style={subText}>{line.modifiers.map((m: any) => m.option).filter(Boolean).join("، ")}</div> : null}
    {line.notes && <div style={subText}>{line.notes}</div>}
    {editable && <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
      <button style={secondaryButton} disabled={busy || line.qty <= 1} onClick={() => onQty(line.qty - 1)}>−</button>
      <b style={{ padding: 8 }}>{line.qty}</b>
      <button style={secondaryButton} disabled={busy} onClick={() => onQty(line.qty + 1)}>+</button>
      <button style={secondaryButton} disabled={busy} onClick={onRemove}>{text("حذف", "Remove")}</button>
    </div>}
  </div>;
}

function KitchenPanel({ repo, stations, menu, language, text, refresh, setError, isActive }: {
  repo: ReturnType<typeof createRestaurantRepository>; stations: RestaurantStation[]; menu: RestaurantMenuItem[]; language: string;
  text: (ar: string, en: string) => string; refresh: () => Promise<void>;
  setError: (s: string) => void; isActive: boolean;
}) {
  const [tickets, setTickets] = useState<Array<{ order: RestaurantOrder; items: RestaurantOrderLine[] }>>([]);
  const [station, setStation] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try { setTickets(await repo.listKitchen(station) as any); setError(""); }
    catch (e: any) { setError(e?.message ?? text("تعذر تحميل تذاكر المطبخ", "Could not load kitchen tickets")); }
    finally { setLoading(false); }
  }, [repo, station, setError, text]);
  useEffect(() => {
    if (!isActive) return;
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load, isActive]);
  return <section style={cardStyle}>
    <div style={sectionTitle}><h2 style={{ margin: 0 }}>{text("شاشة المطبخ", "Kitchen display")}</h2><button style={secondaryButton} onClick={() => void load()}>{text("تحديث", "Refresh")}</button></div>
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "10px 0" }}>
      <button style={chip(station === "")} onClick={() => setStation("")}>{text("الكل", "All stations")}</button>
      {stations.map((entry) => <button key={entry.id} style={chip(station === entry.stationKey)} onClick={() => setStation(entry.stationKey)}>{language === "en" ? entry.nameEn || entry.nameAr : entry.nameAr}</button>)}
    </div>
    {loading ? <div style={emptyStyle}>{text("جار التحميل…", "Loading…")}</div> : <div style={ticketsGrid}>
      {tickets.map((ticket) => <div key={ticket.order.id} style={ticketCard}>
        <div style={sectionTitle}><div><b>{ticket.order.orderNumber}</b><div style={subText}>{channelLabel(ticket.order.channel, language as any)} · {ticket.order.tableId ?? ticket.order.customerName ?? ""}</div></div><b>{ticket.items.length}</b></div>
        {ticket.items.map((line) => <div key={line.id} style={lineCard}>
          <b>{line.qty} × {language === "en" ? menu.find((item) => item.id === line.menuItemId)?.nameEn || line.nameSnapshot : line.nameSnapshot}</b>
          {line.modifiers?.length ? <div style={subText}>{line.modifiers.map((modifier: any) => modifier.option).filter(Boolean).join("، ")}</div> : null}
          {line.notes && <div style={subText}>{line.notes}</div>}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 5, marginTop: 7 }}>
            <span>{statusLabel(line.status, language as any)}</span>
            {line.status === "pending" && <button style={secondaryButton} onClick={() => void repo.setKitchenStatus(ticket.order.id, line.id, "preparing").then(load).then(() => refresh()).catch((e) => setError(e.message))}>{text("بدء", "Start")}</button>}
            {line.status === "preparing" && <button style={secondaryButton} onClick={() => void repo.setKitchenStatus(ticket.order.id, line.id, "ready").then(load).then(() => refresh()).catch((e) => setError(e.message))}>{text("جاهز", "Ready")}</button>}
            {line.status === "ready" && <button style={primaryButton} onClick={() => void repo.setKitchenStatus(ticket.order.id, line.id, "served").then(load).then(() => refresh()).catch((e) => setError(e.message))}>{text("تم التقديم", "Served")}</button>}
          </div>
        </div>)}
      </div>)}
      {!tickets.length && <div style={emptyStyle}>{text("لا توجد تذاكر جديدة", "No active kitchen tickets")}</div>}
    </div>}
  </section>;
}

function ModifierDialog({ item, choices, setChoices, cancel, confirm, text }: {
  item: RestaurantMenuItem; choices: Record<string, string[]>; setChoices: (v: Record<string, string[]>) => void;
  cancel: () => void; confirm: () => void; text: (ar: string, en: string) => string;
}) {
  return <div style={overlayStyle}><div style={dialogStyle}>
    <div style={sectionTitle}><h2 style={{ margin: 0 }}>{text("إضافات", "Modifiers")} · {item.nameAr}</h2><button style={secondaryButton} onClick={cancel}>×</button></div>
    {(item.modifierGroups ?? []).map((group) => <div key={group.id} style={{ marginTop: 12 }}>
      <b>{text(group.nameAr, group.nameEn || group.nameAr)} {group.minSelections ? `(${text("مطلوب", "required")})` : ""}</b>
      {(group.options ?? []).map((option) => {
        const key = String(group.id);
        const checked = (choices[key] ?? []).includes(String(option.id));
        const max = Number(group.maxSelections ?? 1);
        return <label key={option.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 2px" }}>
          <input type={max === 1 ? "radio" : "checkbox"} name={`modifier-${key}`} checked={checked} onChange={() => {
            const current = choices[key] ?? [];
            const next = checked ? current.filter((id) => id !== String(option.id)) : max === 1 ? [String(option.id)] : current.length < max ? [...current, String(option.id)] : current;
            setChoices({ ...choices, [key]: next });
          }} />
          <span>{text(option.nameAr, option.nameEn || option.nameAr)}</span>
          <small style={{ marginInlineStart: "auto" }}>{Number(option.price ?? option.priceDelta ?? 0).toFixed(2)}</small>
        </label>;
      })}
    </div>)}
    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
      <button style={secondaryButton} onClick={cancel}>{text("إلغاء", "Cancel")}</button>
      <button style={primaryButton} onClick={confirm}>{text("إضافة للطلب", "Add to order")}</button>
    </div>
  </div></div>;
}

function SetupList<T extends { id: number }>({ title, rows, label, onEdit, onDelete, text }: {
  title: string; rows: T[]; label: (row: T) => string; onEdit: (row: T) => void;
  onDelete: (row: T) => void; text: (ar: string, en: string) => string;
}) {
  return <div style={subCard}><h3>{title}</h3>{rows.map((row) => <div key={row.id} style={{ display: "flex", justifyContent: "space-between", gap: 6, padding: "6px 0", borderBottom: "1px solid #e2e8f0" }}>
    <span>{label(row)}</span><span style={{ display: "flex", gap: 5 }}><button style={secondaryButton} onClick={() => onEdit(row)}>{text("تعديل", "Edit")}</button><button style={secondaryButton} onClick={() => onDelete(row)}>{text("تعطيل/حذف", "Disable")}</button></span>
  </div>)}{!rows.length && <div style={subText}>{text("لا توجد بيانات", "No records")}</div>}</div>;
}

function Stat({ title, value }: { title: string; value: string }) {
  return <div style={statCard}><span>{title}</span><b>{value}</b></div>;
}

async function printRestaurantReceipt(
  order: RestaurantOrder, lines: RestaurantInvoiceLine[], totals: ReturnType<typeof calculateRestaurantInvoiceTotals>,
  method: "cash" | "card", companyName: string, language: string,
) {
  if (TAURI_MODE !== "tauri") return;
  const printers = await listPrinters();
  const printerName = localStorage.getItem("pos_desktop_peripherals_printer") || printers.find((p) => p.isDefault)?.name;
  if (!printerName) throw new Error("No local receipt printer is configured.");
  const body: ReceiptLine[] = [
    { text: `${language === "en" ? "Restaurant order" : "طلب مطعم"} ${order.orderNumber} · ${channelLabel(order.channel, language)}`, bold: true },
    ...lines.map((line) => ({ text: `${line.qty} × ${language === "en" ? line.nameEn || line.nameAr : line.nameAr}  ${(line.grossUnitPrice * line.qty).toFixed(2)}` })),
    { text: "--------------------------------" },
    { text: `${language === "en" ? "Subtotal" : "قبل الضريبة"}: ${totals.subtotal.toFixed(2)}` },
    { text: `${language === "en" ? "VAT" : "الضريبة"}: ${totals.vat.toFixed(2)}` },
    { text: `${language === "en" ? "TOTAL" : "الإجمالي"}: ${totals.total.toFixed(2)}`, bold: true },
    { text: `${language === "en" ? "Payment" : "الدفع"}: ${method === "cash" ? (language === "en" ? "Cash" : "نقدي") : (language === "en" ? "Card" : "بطاقة")}` },
  ];
  await printReceipt({ printerName, header: [{ text: companyName, center: true }], body, footer: [{ text: new Date().toLocaleString(), center: true }], cut: true });
}

function itemModifiersForRestaurant(item: LocalItem | undefined, catalog: LocalItem[]): RestaurantModifierGroup[] {
  return (item?.metadata?.restaurantModifierGroups ?? []).map((group) => ({
    id: group.id,
    nameAr: group.nameAr,
    nameEn: group.nameEn ?? undefined,
    minSelections: group.required ? Math.max(1, group.minSelect) : group.minSelect,
    maxSelections: group.selectionMode === "single" ? 1 : Math.max(1, group.maxSelect),
    options: group.options.map((option) => {
      const linked = catalog.find((candidate) => candidate.id === option.itemId);
      return {
        id: option.id,
        itemId: option.itemId,
        itemType: (linked?.metadata?.businessType ?? linked?.nature) === "service" ? "service" : "stock",
        nameAr: linked?.nameAr ?? `صنف ${option.itemId}`,
        nameEn: linked?.nameEn ?? undefined,
        price: Number(option.extraPrice) || 0,
        vatRate: Number(linked?.vatRate) || 0,
        vatIncluded: true,
        consumptionQtyPerSelection: Number(option.consumptionQtyPerSelection) || 1,
      };
    }),
  }));
}

function channelLabel(channel: RestaurantChannel, language: string) {
  const labels: Record<RestaurantChannel, [string, string]> = {
    dine_in: ["صالة", "Dine-in"], takeaway: ["سفري", "Takeaway"], delivery: ["توصيل", "Delivery"],
  };
  return labels[channel]?.[language === "en" ? 1 : 0] ?? channel;
}
function statusLabel(status: string, language: string) {
  const labels: Record<string, [string, string]> = {
    open: ["مفتوح", "Open"], sent: ["أُرسل للمطبخ", "Sent"], preparing: ["قيد التحضير", "Preparing"],
    ready: ["جاهز", "Ready"], served: ["تم التقديم", "Served"], billed: ["مفوتر", "Billed"],
    cancelled: ["ملغى", "Cancelled"], booked: ["محجوز", "Booked"], seated: ["تم التسكين", "Seated"],
    no_show: ["لم يحضر", "No-show"], pending: ["بانتظار المطبخ", "Pending"],
    confirmed: ["مؤكد", "Confirmed"], waiting: ["قائمة انتظار", "Waiting"],
  };
  return labels[status]?.[language === "en" ? 1 : 0] ?? status;
}
function tableCard(status: string): React.CSSProperties {
  const color = status === "free" ? "#0f766e" : status === "reserved" ? "#a16207" : "#b91c1c";
  return { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 5, padding: 14, borderRadius: 12, border: `1px solid ${color}40`, background: `${color}0d`, color: "#0f172a", textAlign: "start", cursor: "pointer" };
}
function chip(active: boolean): React.CSSProperties {
  return { border: `1px solid ${active ? "#087f72" : "#cbd5e1"}`, borderRadius: 999, padding: "7px 11px", background: active ? "#087f72" : "#fff", color: active ? "#fff" : "#334155", cursor: "pointer", fontWeight: 650 };
}
function tabButton(active: boolean): React.CSSProperties {
  return { border: 0, borderBottom: `3px solid ${active ? "#087f72" : "transparent"}`, padding: "11px 13px", background: "transparent", color: active ? "#065f55" : "#64748b", fontWeight: 750, cursor: "pointer", whiteSpace: "nowrap" };
}
const pageStyle: React.CSSProperties = { minHeight: "100%", padding: 18, background: "#f3f7f7", color: "#102a2a", display: "flex", flexDirection: "column", gap: 12, fontFamily: "inherit" };
const headerStyle: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "15px 18px", borderRadius: 14, background: "#fff", border: "1px solid #d9e5e4" };
const modeNotice: React.CSSProperties = { padding: "10px 14px", borderRadius: 10, color: "#475569", background: "#e8f2f1", fontSize: 12 };
const tabBar: React.CSSProperties = { display: "flex", overflowX: "auto", background: "#fff", borderRadius: 12, border: "1px solid #d9e5e4" };
const cardStyle: React.CSSProperties = { background: "#fff", border: "1px solid #d9e5e4", borderRadius: 14, padding: 16, marginBottom: 12 };
const subCard: React.CSSProperties = { background: "#f8fbfb", border: "1px solid #dce8e7", borderRadius: 11, padding: 12 };
const sectionTitle: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 };
const subText: React.CSSProperties = { color: "#64748b", fontSize: 12, marginTop: 4 };
const emptyStyle: React.CSSProperties = { textAlign: "center", color: "#64748b", padding: 22, borderRadius: 10, background: "#f8fafc" };
const listGrid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(230px,1fr))", gap: 9 };
const listCard: React.CSSProperties = { display: "flex", flexDirection: "column", textAlign: "start", gap: 4, padding: 11, border: "1px solid #dce8e7", borderRadius: 10, background: "#fff", color: "#0f172a" };
const lineCard: React.CSSProperties = { padding: 10, marginBottom: 7, border: "1px solid #dce8e7", borderRadius: 9, background: "#fff" };
const menuCard: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 7, minHeight: 82, textAlign: "start", border: "1px solid #cbd5e1", borderRadius: 11, padding: 11, background: "#fff", color: "#0f172a", cursor: "pointer" };
const totalBox: React.CSSProperties = { position: "sticky", bottom: 0, marginTop: 12, padding: 12, border: "1px solid #99d5ca", borderRadius: 11, background: "#effcf8" };
const setupGrid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 11, marginTop: 12 };
const twoCols: React.CSSProperties = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 };
const ticketsGrid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(280px,1fr))", gap: 10 };
const ticketCard: React.CSSProperties = { background: "#12212a", color: "#fff", padding: 12, borderRadius: 12, border: "1px solid #28414d" };
const statsGrid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10 };
const statCard: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: 14, border: "1px solid #dce8e7", borderRadius: 11, background: "#f8fbfb" };
const errorBox: React.CSSProperties = { padding: 11, background: "#fef2f2", color: "#991b1b", border: "1px solid #fecaca", borderRadius: 9 };
const successBox: React.CSSProperties = { padding: 11, background: "#ecfdf5", color: "#065f46", border: "1px solid #a7f3d0", borderRadius: 9 };
const warningBox: React.CSSProperties = { padding: 11, background: "#fffbeb", color: "#92400e", border: "1px solid #fde68a", borderRadius: 9, margin: "8px 0" };
const overlayStyle: React.CSSProperties = { position: "fixed", inset: 0, zIndex: 2000, display: "grid", placeItems: "center", padding: 16, background: "rgba(15,23,42,.55)" };
const dialogStyle: React.CSSProperties = { width: "min(560px, 100%)", maxHeight: "85vh", overflow: "auto", padding: 18, background: "#fff", borderRadius: 14, color: "#0f172a", boxShadow: "0 20px 70px #0004" };
