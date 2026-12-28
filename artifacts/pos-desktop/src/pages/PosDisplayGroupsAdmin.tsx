import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import type { ApiClient } from "../lib/api";
import { createRestaurantRepository } from "../lib/restaurant";
import type { PosDisplayGroup, PosDisplaySubgroup } from "../lib/posDisplayGroups";
import { emitData } from "../lib/dataBus";

type Props = { api: ApiClient | null; standalone: boolean };
type FormMode = "group" | "subgroup";

const fieldStyle: CSSProperties = {
  width: "100%", minWidth: 0, boxSizing: "border-box", padding: "9px 10px",
  border: "1px solid #cbd5e1", borderRadius: 7, background: "#fff",
};
const buttonStyle: CSSProperties = {
  padding: "8px 12px", border: "1px solid #cbd5e1", borderRadius: 7,
  background: "#fff", cursor: "pointer", fontWeight: 600,
};

export default function PosDisplayGroupsAdmin({ api, standalone }: Props) {
  const repo = useMemo(() => createRestaurantRepository(api, standalone), [api, standalone]);
  const [groups, setGroups] = useState<PosDisplayGroup[]>([]);
  const [subgroups, setSubgroups] = useState<PosDisplaySubgroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editingGroup, setEditingGroup] = useState<PosDisplayGroup | null>(null);
  const [editingSubgroup, setEditingSubgroup] = useState<PosDisplaySubgroup | null>(null);
  const [mode, setMode] = useState<FormMode>("group");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState({
    code: "", nameAr: "", nameEn: "", parentPosGroupId: "", isActive: true,
  });

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [nextGroups, nextSubgroups] = await Promise.all([
        repo.listPosDisplayGroups(),
        repo.listPosDisplaySubgroups(),
      ]);
      setGroups(nextGroups);
      setSubgroups(nextSubgroups);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر تحميل مجموعات العرض.");
    } finally {
      setLoading(false);
    }
  }, [repo]);

  useEffect(() => { void refresh(); }, [refresh]);

  function startGroup(group?: PosDisplayGroup) {
    setFormOpen(true);
    setMode("group");
    setEditingGroup(group ?? null);
    setEditingSubgroup(null);
    setForm({
      code: group?.code ?? "",
      nameAr: group?.nameAr ?? "",
      nameEn: group?.nameEn ?? "",
      parentPosGroupId: "",
      isActive: group?.isActive !== false,
    });
  }

  function startSubgroup(parentId: number, subgroup?: PosDisplaySubgroup) {
    setFormOpen(true);
    setMode("subgroup");
    setEditingSubgroup(subgroup ?? null);
    setEditingGroup(null);
    setForm({
      code: subgroup?.code ?? "",
      nameAr: subgroup?.nameAr ?? "",
      nameEn: subgroup?.nameEn ?? "",
      parentPosGroupId: String(subgroup?.parentPosGroupId ?? parentId),
      isActive: subgroup?.isActive !== false,
    });
  }

  async function save() {
    if (!standalone) return;
    setError("");
    try {
      if (!form.code.trim() || !form.nameAr.trim()) {
        setError("أدخل الكود والاسم العربي.");
        return;
      }
      if (mode === "group") {
        await repo.saveLocalPosDisplayGroup({
          ...(editingGroup ? { id: editingGroup.id } : {}),
          code: form.code.trim(),
          nameAr: form.nameAr.trim(),
          nameEn: form.nameEn.trim() || null,
          isActive: form.isActive,
        });
      } else {
        const parentPosGroupId = Number(form.parentPosGroupId);
        if (!Number.isInteger(parentPosGroupId) || parentPosGroupId <= 0) {
          setError("اختر مجموعة رئيسية صالحة.");
          return;
        }
        await repo.saveLocalPosDisplaySubgroup({
          ...(editingSubgroup ? { id: editingSubgroup.id } : {}),
          parentPosGroupId,
          code: form.code.trim(),
          nameAr: form.nameAr.trim(),
          nameEn: form.nameEn.trim() || null,
          isActive: form.isActive,
          sortOrder: editingSubgroup?.sortOrder ?? 0,
        });
      }
      await refresh();
      setFormOpen(false);
      setEditingGroup(null);
      setEditingSubgroup(null);
      emitData("items");
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر حفظ مجموعة العرض.");
    }
  }

  async function toggleActive(group: PosDisplayGroup | PosDisplaySubgroup, kind: FormMode) {
    if (!standalone) return;
    setError("");
    try {
      if (kind === "group") {
        const row = group as PosDisplayGroup;
        await repo.saveLocalPosDisplayGroup({ ...row, isActive: row.isActive === false });
      } else {
        const row = group as PosDisplaySubgroup;
        await repo.saveLocalPosDisplaySubgroup({ ...row, isActive: row.isActive === false });
      }
      await refresh();
      emitData("items");
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر تحديث الحالة.");
    }
  }

  const activeGroups = groups.filter((group) => group.isActive !== false);

  return (
    <div style={{ maxWidth: 1180, margin: "0 auto", color: "#172b3a" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, marginBottom: 16, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 23, fontWeight: 800 }}>مجموعات عرض نقاط البيع</div>
          <div style={{ color: "#64748b", marginTop: 4 }}>
            {standalone
              ? "تُحفظ مجموعات هذا الجهاز محلياً، وهي منفصلة عن مجموعات الحسابات."
              : "تستخدم هذه الشاشة مجموعات العرض المعرفة في ERP؛ أدرها من الويب."}
          </div>
        </div>
        {standalone && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button data-testid="button-add-pos-display-group" style={buttonStyle} onClick={() => startGroup()}>مجموعة جديدة</button>
            <button data-testid="button-add-pos-display-subgroup" style={buttonStyle} onClick={() => startSubgroup(activeGroups[0]?.id ?? 0)}>مجموعة فرعية جديدة</button>
          </div>
        )}
      </header>

      {!standalone && (
        <div data-testid="status-pos-display-groups-source" style={{ padding: 12, marginBottom: 14, borderRadius: 8, background: "#eff6ff", color: "#1e40af" }}>
          في وضع السحابة، الويب هو المصدر المعتمد. هذه المجموعات تُستخدم للعرض في Windows ولا تُنسخ إلى بيانات المحاسبة.
        </div>
      )}
      {error && <div data-testid="status-pos-display-groups-error" role="alert" style={{ padding: 10, marginBottom: 12, background: "#fef2f2", color: "#b91c1c", borderRadius: 7 }}>{error}</div>}

      {standalone && formOpen && (
        <section style={{ border: "1px solid #dbe3e8", borderRadius: 10, padding: 14, marginBottom: 16, background: "#fff" }}>
          <div style={{ fontWeight: 700, marginBottom: 10 }}>{mode === "group" ? (editingGroup ? "تعديل مجموعة" : "إضافة مجموعة عرض") : (editingSubgroup ? "تعديل مجموعة فرعية" : "إضافة مجموعة فرعية")}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
            <label>الكود<input data-testid="input-pos-display-group-code" style={fieldStyle} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></label>
            <label>الاسم بالعربية<input data-testid="input-pos-display-group-name-ar" style={fieldStyle} value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} /></label>
            <label>الاسم بالإنجليزية<input data-testid="input-pos-display-group-name-en" style={fieldStyle} value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            {mode === "subgroup" && (
              <label>المجموعة الرئيسية
                <select data-testid="select-pos-display-parent-group" style={fieldStyle} value={form.parentPosGroupId} onChange={(e) => setForm({ ...form, parentPosGroupId: e.target.value })}>
                  <option value="">اختر مجموعة</option>
                  {activeGroups.map((group) => <option key={group.id} value={group.id}>{group.nameAr}</option>)}
                </select>
              </label>
            )}
          </div>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 12 }}>
            <input data-testid="checkbox-pos-display-group-active" type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
            مفعّلة في نقطة البيع
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button data-testid="button-save-pos-display-group" style={{ ...buttonStyle, background: "#0f766e", color: "#fff" }} onClick={() => void save()}>حفظ</button>
            <button data-testid="button-cancel-pos-display-group" style={buttonStyle} onClick={() => setFormOpen(false)}>إلغاء</button>
          </div>
        </section>
      )}

      {loading ? <div data-testid="status-pos-display-groups-loading" style={{ padding: 24 }}>جارٍ تحميل المجموعات…</div> : groups.length === 0 ? (
        <div data-testid="status-pos-display-groups-empty" style={{ padding: 24, border: "1px dashed #cbd5e1", borderRadius: 10, textAlign: "center" }}>لا توجد مجموعات عرض بعد.</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
          {groups.map((group) => {
            const children = subgroups
              .filter((subgroup) => subgroup.parentPosGroupId === group.id)
              .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id);
            return (
              <section data-testid={`card-pos-display-group-${group.id}`} key={group.id} style={{ border: "1px solid #dbe3e8", borderRadius: 10, padding: 14, background: "#fff", opacity: group.isActive === false ? 0.65 : 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "start" }}>
                  <div>
                    <div style={{ fontWeight: 800 }}>{group.nameAr}</div>
                    <div style={{ color: "#64748b", fontSize: 12 }}>{group.code}{group.nameEn ? ` · ${group.nameEn}` : ""}</div>
                  </div>
                  {standalone && <div style={{ display: "flex", gap: 6 }}>
                    <button data-testid={`button-edit-pos-display-group-${group.id}`} style={buttonStyle} onClick={() => startGroup(group)}>تعديل</button>
                    <button data-testid={`button-toggle-pos-display-group-${group.id}`} style={buttonStyle} onClick={() => void toggleActive(group, "group")}>{group.isActive === false ? "تفعيل" : "تعطيل"}</button>
                  </div>}
                </div>
                {children.length > 0 && <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
                  {children.map((subgroup) => (
                    <div key={subgroup.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "7px 9px", background: "#f8fafc", borderRadius: 7, opacity: subgroup.isActive === false ? 0.55 : 1 }}>
                      <span>{subgroup.nameAr}<small style={{ color: "#64748b" }}> · {subgroup.code}</small></span>
                      {standalone && <span style={{ display: "flex", gap: 5 }}>
                        <button data-testid={`button-edit-pos-display-subgroup-${subgroup.id}`} style={buttonStyle} onClick={() => startSubgroup(group.id, subgroup)}>تعديل</button>
                        <button data-testid={`button-toggle-pos-display-subgroup-${subgroup.id}`} style={buttonStyle} onClick={() => void toggleActive(subgroup, "subgroup")}>{subgroup.isActive === false ? "تفعيل" : "تعطيل"}</button>
                      </span>}
                    </div>
                  ))}
                </div>}
                {standalone && <button data-testid={`button-add-pos-display-subgroup-${group.id}`} style={{ ...buttonStyle, marginTop: 10 }} onClick={() => startSubgroup(group.id)}>إضافة مجموعة فرعية</button>}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
