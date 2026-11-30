// Hosted activation requires a separately approved cutover after owners reconcile
// future legacy windows. This gate enables only isolated integration tests.
export function isPublicArrivalSelectionEnabled() {
  return process.env.NODE_ENV === "test" &&
    process.env.BGH_TEST_PUBLIC_ARRIVALS === "1";
}
