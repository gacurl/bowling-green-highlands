import assert from "node:assert/strict";
import test from "node:test";
import { isPublicArrivalSelectionEnabled } from "./arrival-cutover";

test("Vercel Preview enables explicit scheduling with the exact server flag", () => {
  const preview = { NODE_ENV: "production", VERCEL_ENV: "preview" } as const;
  assert.equal(isPublicArrivalSelectionEnabled({
    ...preview, BGH_PREVIEW_PUBLIC_ARRIVALS: "1",
  }), true);

  for (const flag of [undefined, "", "0", "true", " 1 "]) {
    assert.equal(isPublicArrivalSelectionEnabled({
      ...preview, BGH_PREVIEW_PUBLIC_ARRIVALS: flag, BGH_PRODUCTION_PUBLIC_ARRIVALS: "1",
    }), false);
  }
});

test("Vercel Production requires its own exact server flag", () => {
  const production = {
    NODE_ENV: "production",
    VERCEL_ENV: "production",
    BGH_PREVIEW_PUBLIC_ARRIVALS: "1",
    BGH_TEST_PUBLIC_ARRIVALS: "1",
  } as const;
  assert.equal(isPublicArrivalSelectionEnabled({
    ...production, BGH_PRODUCTION_PUBLIC_ARRIVALS: "1",
  }), true);

  for (const flag of [undefined, "", "0", "true", " 1 "]) {
    assert.equal(isPublicArrivalSelectionEnabled({
      ...production, BGH_PRODUCTION_PUBLIC_ARRIVALS: flag,
    }), false);
  }
});

test("the Production flag cannot enable Preview, local, unknown or isolated test environments", () => {
  for (const target of ["preview", "development", "Production", undefined]) {
    assert.equal(isPublicArrivalSelectionEnabled({
      NODE_ENV: "production", VERCEL_ENV: target, BGH_PRODUCTION_PUBLIC_ARRIVALS: "1",
    }), false);
  }
  assert.equal(isPublicArrivalSelectionEnabled({
    NODE_ENV: "test", BGH_PRODUCTION_PUBLIC_ARRIVALS: "1",
  }), false);
});

test("the Preview flag cannot enable Production, local, or unknown environments", () => {
  for (const target of ["production", "development", "Preview", undefined]) {
    assert.equal(isPublicArrivalSelectionEnabled({
      NODE_ENV: "production", VERCEL_ENV: target,
      BGH_PREVIEW_PUBLIC_ARRIVALS: "1", BGH_TEST_PUBLIC_ARRIVALS: "1",
    }), false);
  }
});

test("the isolated test gate requires its own exact flag and cannot override Production", () => {
  assert.equal(isPublicArrivalSelectionEnabled({
    NODE_ENV: "test", BGH_TEST_PUBLIC_ARRIVALS: "1",
  }), true);
  assert.equal(isPublicArrivalSelectionEnabled({
    NODE_ENV: "test", VERCEL_ENV: "preview", BGH_PREVIEW_PUBLIC_ARRIVALS: "1",
  }), false);
  assert.equal(isPublicArrivalSelectionEnabled({
    NODE_ENV: "test", BGH_TEST_PUBLIC_ARRIVALS: "true",
  }), false);
  assert.equal(isPublicArrivalSelectionEnabled({
    NODE_ENV: "test", VERCEL_ENV: "production", BGH_TEST_PUBLIC_ARRIVALS: "1",
  }), false);
});
