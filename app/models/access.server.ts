// A save or upload Shopify refused this staff member (ARCHITECTURE §15): the
// 403 with code `access`. Its message is the line that says which access to
// ask the store owner for, read from the refusal's raw text (`detail`), which
// itself is only logged. Each screen draws the rest of its banner.
import { data } from "react-router";
import type { AccessDeniedError } from "./admin.server";

// ponytail: keyword match on Shopify's "Access denied for <field>. Required
// access: `<scope>`" text; read `extensions.requiredAccess` if it ever varies.
const AREAS: [RegExp, string][] = [
  [/metaobject/i, "Metaobjects"],
  [/\bfile|_files\b/i, "Files"], // fileCreate, `write_files`
  [/product|publication/i, "Products"],
];

export function accessLine(
  err: AccessDeniedError,
  verb: "edit" | "delete" = "edit",
  whom = "your account",
) {
  const area = AREAS.find(([re]) => re.test(err.detail))?.[1];
  return area
    ? `Ask the store owner to give ${whom} ${verb} access to ${area} in Settings › Users.`
    : "Ask the store owner to check your account's access in Settings › Users.";
}

export const refused = (...args: Parameters<typeof accessLine>) =>
  data(
    { error: { code: "access", message: accessLine(...args) } },
    { status: 403 },
  );
