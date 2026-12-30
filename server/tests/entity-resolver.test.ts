import type { Entity } from "@mail-risk-intelligence/shared";
import { expect, it } from "vitest";
import { resolveEntityKey } from "../src/domain/entity-resolver.js";

function key(kind: Entity["kind"], label: string, emailId = "one", id = "p") {
  return resolveEntityKey({ kind, label, id }, emailId);
}

it("matches a single mailbox across messages while preserving entity kind and address details", () => {
  const sam = key("person", "Sam <Sam@Example.org>");
  expect(sam).toEqual(key("person", "sam@example.ORG", "two", "other"));
  expect(sam).not.toEqual(key("person", "Sam <sam+work@example.org>"));
  expect(sam).not.toEqual(key("person", "Sam <sam@other.org>"));
  expect(sam).not.toEqual(key("organization", "sam@example.org"));
  expect(sam).not.toEqual(key("person", "Sam"));
});

it.each(["Sam", "Sam Lee", "s***@example.org", "Sam <sam@>", "a@example.org, Sam <sam@example.org>"])(
  "keeps ambiguous person labels local to the message and entity (%s)", label => {
    expect(key("person", label)).not.toEqual(key("person", label, "two"));
    expect(key("person", label)).not.toEqual(key("person", label, "one", "other"));
  },
);

it("normalizes Unicode and spacing but only folds case for organization names", () => {
  expect(key("organization", "  Cafe\u0301   Group ")).toEqual(key("organization", "CAFÉ GROUP", "two"));
  expect(key("organization", "River Bank")).not.toEqual(key("organization", "River Banks"));
  expect(key("location", "New  York")).toEqual(key("location", "New York", "two"));
  expect(key("location", "New York")).not.toEqual(key("location", "NEW YORK"));
});

it("preserves leading zeros and keeps masked or partial account numbers local", () => {
  expect(key("account", "Account: 0012-3456")).toEqual(key("account", "00123456", "two"));
  expect(key("account", "00123456")).not.toEqual(key("account", "123456"));
  for (const label of ["3456", "ending in 3456", "XXXX-3456", "••••3456"]) {
    expect(key("account", label)).not.toEqual(key("account", label, "two"));
  }
});
