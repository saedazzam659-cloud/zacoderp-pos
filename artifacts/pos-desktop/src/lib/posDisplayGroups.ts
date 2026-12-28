import { lsRead, lsWrite } from "./localStore";

export type PosDisplayGroup = {
  id: number;
  companyId?: number;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  imageUrl?: string | null;
  isActive?: boolean;
};

export type PosDisplaySubgroup = {
  id: number;
  companyId?: number;
  parentPosGroupId: number;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  imageUrl?: string | null;
  isActive?: boolean;
  sortOrder?: number;
};

const CLOUD_GROUPS_KEY = "pos_desktop_cloud_pos_display_groups_v1";

export function saveCloudPosDisplayGroups(
  groups: PosDisplayGroup[] | null | undefined,
  subgroups: PosDisplaySubgroup[] | null | undefined,
  companyId?: number,
): void {
  try {
    if (!Array.isArray(groups) || !Array.isArray(subgroups)) return;
    lsWrite(CLOUD_GROUPS_KEY, {
      groups,
      subgroups,
      companyId,
      savedAt: new Date().toISOString(),
    });
  } catch {
    // A failed cache write must not block catalog synchronization.
  }
}

export function loadCloudPosDisplayGroups(companyId?: number): {
  groups: PosDisplayGroup[];
  subgroups: PosDisplaySubgroup[];
} {
  const saved = lsRead<{
    groups?: PosDisplayGroup[];
    subgroups?: PosDisplaySubgroup[];
    companyId?: number;
  } | null>(CLOUD_GROUPS_KEY, null);
  if (companyId == null || saved?.companyId !== companyId) {
    return { groups: [], subgroups: [] };
  }
  return {
    groups: Array.isArray(saved?.groups) ? saved.groups : [],
    subgroups: Array.isArray(saved?.subgroups) ? saved.subgroups : [],
  };
}
