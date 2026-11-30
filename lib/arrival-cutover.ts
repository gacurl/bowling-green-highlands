import "server-only";

export function isPublicArrivalSelectionEnabled(
  environment: NodeJS.ProcessEnv = process.env,
) {
  // Set this flag only after owner reconciliation and a verified write pause.
  if (environment.VERCEL_ENV === "production") {
    return environment.BGH_PRODUCTION_PUBLIC_ARRIVALS === "1";
  }

  if (environment.NODE_ENV === "test") {
    return environment.BGH_TEST_PUBLIC_ARRIVALS === "1";
  }

  return environment.VERCEL_ENV === "preview" &&
    environment.BGH_PREVIEW_PUBLIC_ARRIVALS === "1";
}
