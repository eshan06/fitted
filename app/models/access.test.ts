import { describe, expect, it } from "vitest";
import { AccessDeniedError } from "./admin.server";
import { accessLine } from "./access.server";

const refusal = (text: string) => new AccessDeniedError(text);

describe("accessLine", () => {
  it.each([
    ["Access denied for metaobjectUpsert field.", "Metaobjects"],
    ["Required access: `write_files` access scope.", "Files"],
    ["Access denied for fileCreate field.", "Files"],
    ["Access denied for publishablePublish. `write_publications`", "Products"],
    ["Access denied for productUpdate field.", "Products"],
  ])("names the access Shopify's refusal names: %s", (text, area) => {
    expect(accessLine(refusal(text))).toBe(
      `Ask the store owner to give your account edit access to ${area} in Settings › Users.`,
    );
  });

  it("asks for a check when the refusal names none of them", () => {
    for (const text of ["HTTP 403", "Access denied for metafieldsSet field."])
      expect(accessLine(refusal(text), "delete", "it")).toBe(
        "Ask the store owner to check your account's access in Settings › Users.",
      );
    // "profile" and "profiles" aren't Files.
    for (const text of ["Access denied for profileName", "denied: profiles"])
      expect(accessLine(refusal(text))).toContain(
        "check your account's access",
      );
  });
});
