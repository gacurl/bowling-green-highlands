import "server-only";

export function isPublicArrivalSelectionEnabled(
  environment: NodeJS.ProcessEnv = process.env,
) {
  // Production requires a separate cutover after owners reconcile future windows.
  if (environment.VERCEL_ENV === "production") {
    return false;
  }

  if (environment.NODE_ENV === "test") {
    return environment.BGH_TEST_PUBLIC_ARRIVALS === "1";
  }

  return environment.VERCEL_ENV === "preview" &&
    environment.BGH_PREVIEW_PUBLIC_ARRIVALS === "1";
}
