import type { ApiClient } from "./api";
import { bridgeInvoke, isClient, shouldUseBridge } from "./bridge";
import type { PosDisplayGroup, PosDisplaySubgroup } from "./posDisplayGroups";

export type RestaurantChannel = "dine_in" | "takeaway" | "delivery";
export type RestaurantStatus = "open" | "pending" | "sent" | "preparing" | "ready" | "served" | "billed" | "cancelled";
export type RestaurantKind = "table" | "category" | "menuItem" | "station" | "reservation" | "posGroup" | "posSubgroup";

export type RestaurantTable = {
  id: number; branchId: number; code: string; nameAr: string; nameEn?: string | null;
  area?: string | null; capacity?: number; status: "free" | "occupied" | "reserved";
  currentOrderId?: number | null; isActive?: boolean;
};
export type RestaurantCategory = {
  id: number; code: string; nameAr: string; nameEn?: string | null; sortOrder?: number; isActive?: boolean;
};
export type RestaurantModifierOption = {
  id: string; nameAr: string; nameEn?: string; price?: number; priceDelta?: number;
  itemId?: number; itemType?: "stock" | "service"; vatRate?: number; vatIncluded?: boolean;
  consumptionQtyPerSelection?: number;
};
export type RestaurantModifierGroup = {
  id: string; nameAr: string; nameEn?: string; minSelections?: number; maxSelections?: number;
  options: RestaurantModifierOption[];
};
export type RestaurantMenuItem = {
  id: number; categoryId: number; itemId: number; code: string; nameAr: string; nameEn?: string | null;
  price: number; vatIncluded?: boolean; isActive?: boolean; showInPos?: boolean;
  kitchenStation?: string | null; modifierGroups?: RestaurantModifierGroup[];
  erpItemId?: number | null; erpItemType?: "stock" | "service" | null; vatRate?: number;
};
export type RestaurantOrderLine = {
  id: number; menuItemId: number; erpItemId?: number | null; erpItemType?: "stock" | "service" | null;
  erpVatRate?: number; vatRate?: number; vatIncluded?: boolean; nameSnapshot: string;
  qty: number; price: number; unitPrice?: number; total: number; modifiers?: Array<Record<string, unknown>>;
  kitchenStation?: string | null; notes?: string | null; status: RestaurantStatus;
  sentAt?: string | null; costPrice?: number;
};
export type RestaurantOrder = {
  id: number; branchId: number; orderNumber: string; channel: RestaurantChannel; tableId?: number | null;
  customerName?: string | null; customerPhone?: string | null; deliveryAddress?: string | null;
  guestCount?: number; notes?: string | null; status: RestaurantStatus; items: RestaurantOrderLine[];
  subtotal?: number; vatAmount?: number; total?: number; totalAmount?: number;
  invoiceUuid?: string | null; invoiceNo?: string | null; salesInvoiceId?: number | null;
  createdAt?: string; updatedAt?: string;
};
export type RestaurantReservation = {
  id: number; branchId: number; kind: "reservation" | "waitlist"; tableId?: number | null;
  customerName: string; customerPhone?: string | null; guestCount: number; scheduledAt?: string | null;
  durationMinutes?: number; notes?: string | null; status: "booked" | "confirmed" | "waiting" | "seated" | "cancelled" | "no_show";
};
export type RestaurantStation = { id: number; stationKey: string; nameAr: string; nameEn?: string | null; isActive?: boolean };

async function localCommand<T>(action: string, payload: unknown = {}): Promise<T> {
  if (!shouldUseBridge()) throw new Error("تخزين المطعم المحلي متاح داخل تطبيق ويندوز فقط.");
  const value = await bridgeInvoke<unknown>("restaurant_local_command", {
    action,
    payloadJson: JSON.stringify(payload),
  });
  return value as T;
}

export function createRestaurantRepository(api: ApiClient | null, standalone: boolean) {
  const cloud = () => {
    if (standalone || !api) throw new Error("خدمات السحابة غير متاحة في وضع التشغيل المستقل.");
    return api;
  };
  const local = <T,>(action: string, payload?: unknown) => localCommand<T>(action, payload);
  const listLocal = (kind: string, branchId?: number | null) =>
    local<unknown[]>("list", { kind, branchId: branchId ?? null });

  return {
    listTables: (branchId?: number | null) => standalone
      ? listLocal("table", branchId) as Promise<RestaurantTable[]>
      : cloud().rTables() as Promise<RestaurantTable[]>,
    listCategories: () => standalone
      ? listLocal("category") as Promise<RestaurantCategory[]>
      : cloud().rCategories() as Promise<RestaurantCategory[]>,
    listMenuItems: () => standalone
      ? listLocal("menuItem") as Promise<RestaurantMenuItem[]>
      : cloud().rMenuItems() as Promise<RestaurantMenuItem[]>,
    listStations: () => standalone
      ? listLocal("station") as Promise<RestaurantStation[]>
      : cloud().rKitchenStations() as Promise<RestaurantStation[]>,
    listPosDisplayGroups: () => standalone
      ? listLocal("posGroup") as Promise<PosDisplayGroup[]>
      : isClient()
        ? listLocal("cloudPosGroup") as Promise<PosDisplayGroup[]>
        : cloud().posItemGroups() as Promise<PosDisplayGroup[]>,
    listPosDisplaySubgroups: () => standalone
      ? listLocal("posSubgroup") as Promise<PosDisplaySubgroup[]>
      : isClient()
        ? listLocal("cloudPosSubgroup") as Promise<PosDisplaySubgroup[]>
        : cloud().posItemSubgroups() as Promise<PosDisplaySubgroup[]>,
    saveLocalPosDisplayGroup: (row: Omit<PosDisplayGroup, "id"> & { id?: number }) => {
      if (!standalone) return Promise.reject(new Error("تُدار مجموعات الويب من ERP."));
      return local<PosDisplayGroup>("save", { kind: "posGroup", row });
    },
    saveLocalPosDisplaySubgroup: (row: Omit<PosDisplaySubgroup, "id"> & { id?: number }) => {
      if (!standalone) return Promise.reject(new Error("تُدار مجموعات الويب من ERP."));
      return local<PosDisplaySubgroup>("save", { kind: "posSubgroup", row });
    },
    listOrders: (branchId?: number | null) => standalone
      ? listLocal("order", branchId) as Promise<RestaurantOrder[]>
      : cloud().rOrders() as Promise<RestaurantOrder[]>,
    getOrder: async (id: number) => {
      if (!standalone) return await cloud().rOrder(id) as RestaurantOrder;
      const rows = await listLocal("order");
      const found = rows.find((row) => Number((row as RestaurantOrder).id) === id);
      if (!found) throw new Error("الطلب غير موجود.");
      return found as RestaurantOrder;
    },
    listReservations: (branchId?: number | null) => standalone
      ? listLocal("reservation", branchId) as Promise<RestaurantReservation[]>
      : cloud().rReservations(branchId ?? undefined) as Promise<RestaurantReservation[]>,
    listQrRequests: () => standalone ? Promise.resolve([]) : cloud().rQrRequests(),
    publicTableUrl: (token: string) => {
      if (standalone) throw new Error("رموز QR العامة غير متاحة في التشغيل المستقل.");
      return cloud().rPublicTableUrl(token);
    },
    acceptQrRequest: (id: number) => {
      if (standalone) return Promise.reject(new Error("طلبات QR العامة تحتاج اتصالاً بخدمات المطعم."));
      return cloud().rAcceptQrRequest(id);
    },
    rejectQrRequest: (id: number, reason: string) => {
      if (standalone) return Promise.reject(new Error("طلبات QR العامة تحتاج اتصالاً بخدمات المطعم."));
      return cloud().rRejectQrRequest(id, reason);
    },
    listDeliveryIntegrations: () => standalone ? Promise.resolve([]) : cloud().rDeliveryIntegrations(),
    listDeliveryOrders: (integrationId: number) => {
      if (standalone) return Promise.reject(new Error("موفرو التوصيل الخارجيون يحتاجون اتصالاً."));
      return cloud().rDeliveryOrders(integrationId);
    },
    acceptDeliveryOrder: (integrationId: number, externalOrderId: number) => {
      if (standalone) return Promise.reject(new Error("موفرو التوصيل الخارجيون يحتاجون اتصالاً."));
      return cloud().rAcceptDeliveryOrder(integrationId, externalOrderId);
    },
    createTableQrToken: (id: number) => {
      if (standalone) return Promise.reject(new Error("رمز QR العام يحتاج اتصالاً."));
      return cloud().rCreateTableQrToken(id);
    },
    revokeTableQrToken: (id: number) => {
      if (standalone) return Promise.reject(new Error("رمز QR العام يحتاج اتصالاً."));
      return cloud().rRevokeTableQrToken(id);
    },
    saveMaster: async (kind: RestaurantKind, row: Record<string, unknown>) => {
      if (standalone) return await local("save", { kind, row });
      const remote = cloud();
      const id = Number(row.id) || 0;
      if (kind === "table") return id ? remote.rUpdateTable(id, row) : remote.rCreateTable(row);
      if (kind === "category") return id ? remote.rUpdateCategory(id, row) : remote.rCreateCategory(row);
      if (kind === "menuItem") return id ? remote.rUpdateMenuItem(id, row) : remote.rCreateMenuItem(row);
      if (kind === "station") return id
        ? remote.rUpdateKitchenStation(id, row)
        : remote.rCreateKitchenStation({ nameAr: String(row.nameAr ?? ""), nameEn: String(row.nameEn ?? "") });
      return remote.rCreateReservation(row);
    },
    deleteMaster: async (kind: RestaurantKind, id: number) => {
      if (standalone) return await local("delete", { kind, id });
      const remote = cloud();
      if (kind === "table") return remote.rDeleteTable(id);
      if (kind === "category") return remote.rDeleteCategory(id);
      if (kind === "menuItem") return remote.rDeleteMenuItem(id);
      throw new Error("لا يمكن حذف هذا السجل من الشاشة.");
    },
    createOrder: (input: Record<string, unknown>) => standalone
      ? local<RestaurantOrder>("createOrder", input)
      : cloud().rCreateOrder(input) as Promise<RestaurantOrder>,
    addItem: async (orderId: number, input: Record<string, unknown>) => {
      if (standalone) return local<RestaurantOrder>("addItem", { orderId, ...input });
      await cloud().rAddItem(orderId, input);
      return await cloud().rOrder(orderId) as RestaurantOrder;
    },
    updateItem: async (orderId: number, itemId: number, input: Record<string, unknown>) => {
      if (standalone) return local<RestaurantOrder>("updateItem", { orderId, itemId, ...input });
      await cloud().rUpdateItem(orderId, itemId, input);
      return await cloud().rOrder(orderId) as RestaurantOrder;
    },
    removeItem: async (orderId: number, itemId: number) => {
      if (standalone) return local<RestaurantOrder>("removeItem", { orderId, itemId });
      await cloud().rRemoveItem(orderId, itemId);
      return await cloud().rOrder(orderId) as RestaurantOrder;
    },
    sendOrder: async (orderId: number) => {
      if (standalone) return local<{ order: RestaurantOrder; sentCount: number }>("sendOrder", { orderId });
      const result = await cloud().rSendOrder(orderId);
      return { order: await cloud().rOrder(orderId) as RestaurantOrder, sentCount: Number(result.sentCount ?? 0) };
    },
    setKitchenStatus: async (orderId: number, itemId: number, status: "preparing" | "ready" | "served") => {
      if (standalone) return local<RestaurantOrder>("kitchenStatus", { orderId, itemId, status });
      await cloud().rKitchenSetStatus(itemId, status);
      return await cloud().rOrder(orderId) as RestaurantOrder;
    },
    cancelOrder: (orderId: number) => standalone
      ? local<RestaurantOrder>("cancelOrder", { orderId })
      : cloud().rCancelOrder(orderId),
    tableOperation: (orderId: number, input: Record<string, unknown>) => standalone
      ? local<unknown>("tableOperation", { orderId, ...input })
      : cloud().rTableOperation(orderId, input),
    billOrder: (orderId: number, invoiceUuid: string, invoiceNo: string) => standalone
      ? local<RestaurantOrder>("billOrder", { orderId, invoiceUuid, invoiceNo })
      : Promise.reject(new Error("استخدم إصدار فاتورة السحابة ثم اربطها بالطلب.")),
    cloudBillOrder: (orderId: number, body: { salesInvoiceId: number; customerId?: number | null }) =>
      cloud().rBillOrder(orderId, body),
    createCloudInvoice: (body: Parameters<ApiClient["rCreateSalesInvoice"]>[0]) =>
      cloud().rCreateSalesInvoice(body),
    postCloudInvoice: (id: number) => cloud().rPostSalesInvoice(id),
    cloudPosSettings: (companyId: number) => cloud().rPosSettings(companyId),
    cloudWarehouses: () => cloud().rWarehouses(),
    createReservation: (row: Record<string, unknown>) => standalone
      ? local("save", { kind: "reservation", row })
      : cloud().rCreateReservation(row),
    updateReservationStatus: async (row: RestaurantReservation, status: RestaurantReservation["status"]) => {
      if (standalone) return local("save", { kind: "reservation", row: { ...row, status } });
      if (status === "booked") return row;
      return cloud().rUpdateReservationStatus(row.id, status as "seated" | "cancelled" | "no_show");
    },
    listKitchen: async (station?: string) => {
      if (!standalone) {
        const tickets = await cloud().rKitchen(station) as RestaurantOrder[];
        return tickets.map((order) => ({ order, items: order.items ?? [] }));
      }
      const orders = await listLocal("order") as RestaurantOrder[];
      return orders.filter((order) => !["billed", "cancelled"].includes(order.status))
        .map((order) => ({
          order,
          items: (order.items ?? []).filter((line) => line.sentAt && line.status !== "cancelled" &&
            (!station || line.kitchenStation === station)),
        }))
        .filter((ticket) => ticket.items.length > 0);
    },
  };
}
