import assert from "node:assert/strict";
import test from "node:test";
import { hasStandaloneRestaurantEntitlement } from "../src/lib/restaurantEntitlement.ts";

test("restaurant POS requires both the base POS and restaurant module", () => {
  assert.equal(hasStandaloneRestaurantEntitlement(undefined), false);
  assert.equal(hasStandaloneRestaurantEntitlement([]), false);
  assert.equal(hasStandaloneRestaurantEntitlement(["pos"]), false);
  assert.equal(hasStandaloneRestaurantEntitlement(["restaurant"]), false);
  assert.equal(hasStandaloneRestaurantEntitlement(["pos", "restaurant"]), true);
});
