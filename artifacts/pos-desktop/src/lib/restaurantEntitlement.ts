export function hasStandaloneRestaurantEntitlement(
  modules: readonly string[] | undefined,
): boolean {
  return modules?.includes("pos") === true && modules.includes("restaurant");
}
