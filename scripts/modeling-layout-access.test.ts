import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { canAccessEntity, canAccessField, canTransition, parseAccessRules } from "../lib/modeling/access";
import { validateLayoutInput, validateLayoutRegions, type LayoutDefinition } from "../lib/modeling/layouts";
import { validateFieldValues } from "../lib/modeling/fieldValues";
import type { DcField } from "../lib/modeling/fields";
import { mediaReferenceFrom, resolveMediaUrl, validateMediaReference } from "../lib/media-references";
import { blocksToPlainText, RenderBlocks } from "../lib/blocks";
import { canViewMedia } from "../lib/media";
import type { Block, Media, User } from "../lib/types";

function user(id: number, role: User["role"]): User {
  return { id, role, username: `user${id}`, email: null, display_name: `User ${id}`, bio: "", created_at: "" };
}

const paragraph = { id: "blk_1", type: "paragraph", attrs: { text: "Hello" } };
const region = { id: "main", machine_name: "main", label: "Main", blocks: [paragraph] };

function layout(id: number, machineName: string, blocks: Block[]): LayoutDefinition {
  return {
    id, machine_name: machineName, label: machineName, description: "",
    regions: [{ ...region, blocks }], created_at: "", updated_at: "",
  };
}

function reference(id: string, layoutId: number, machineName: string): Block {
  return { id, type: "layout", attrs: { layout_id: layoutId, machine_name: machineName } };
}

test("layout validation accepts regions, reusable references, and legacy media URLs", () => {
  const result = validateLayoutInput({
    machine_name: "landing", label: "Landing", description: "", regions: [
      {
        ...region,
        blocks: [
          paragraph,
          { id: "blk_2", type: "image", attrs: { url: "/uploads/legacy.png", alt: "Legacy" } },
          { id: "blk_3", type: "layout", attrs: { layout_id: 4, machine_name: "header" } },
          { id: "blk_4", type: "section", attrs: { layout_id: 4, machine_name: "header", section_id: "hero" } },
        ],
      },
    ],
  });
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.regions[0].blocks.length, 4);
});

test("layout validation rejects duplicate ids, unknown blocks, malformed regions, and bad media ids", () => {
  const duplicate = validateLayoutRegions([{ ...region, blocks: [paragraph, paragraph] }]);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.errors.join(" "), /unique/);

  const unknown = validateLayoutRegions([{ ...region, blocks: [{ id: "x", type: "unknown", attrs: {} }] }]);
  assert.equal(unknown.ok, false);
  assert.match(unknown.errors.join(" "), /unsupported/);

  assert.equal(validateLayoutRegions({ main: region }).ok, false);
  const badMedia = validateLayoutRegions([{ ...region, blocks: [{ id: "img", type: "image", attrs: { media_id: -1, url: "" } }] }]);
  assert.equal(badMedia.ok, false);
  assert.match(badMedia.errors.join(" "), /media reference/);

  const malformedReferences = validateLayoutRegions([{ ...region, blocks: [
    { id: "a", type: "layout", attrs: { layout_id: "1", machine_name: "header" } },
    { id: "b", type: "section", attrs: { layout_id: 1, section_id: 1, section_machine_name: "hero" } },
    { id: "c", type: "layout", attrs: { layout_id: 1, machine_name: "INVALID" } },
    { id: "d", type: "layout", attrs: {} },
    { id: "e", type: "section", attrs: { layout_id: 1 } },
  ] }]);
  assert.equal(malformedReferences.ok, false);
  const referenceErrors = malformedReferences.errors.join(" ");
  assert.match(referenceErrors, /invalid layout id/);
  assert.match(referenceErrors, /invalid section id/);
  assert.match(referenceErrors, /invalid layout machine name/);
  assert.match(referenceErrors, /layout reference is required/);
  assert.match(referenceErrors, /section reference is required/);

  const partlyValid = validateLayoutRegions([{ ...region, blocks: [
    { id: "bad", type: "image", attrs: { media_id: -1 } },
    { id: "good", type: "paragraph", attrs: { text: "Still here" } },
  ] }]);
  assert.equal(partlyValid.ok, false);
  assert.deepEqual(partlyValid.regions[0].blocks, [{ id: "good", type: "paragraph", attrs: { text: "Still here" } }]);
});

test("media references preserve direct public URLs, legacy URLs, and authorized private URLs", () => {
  assert.equal(resolveMediaUrl({ url: "/uploads/old.jpg", alt: "Old" }), "/uploads/old.jpg");
  assert.equal(resolveMediaUrl({ media_id: 12, url: "/uploads/new.jpg", visibility: "public" }), "/uploads/new.jpg");
  assert.equal(resolveMediaUrl({ media_id: 12, url: "/api/content/media/12/file", visibility: "private" }), "/api/content/media/12/file");
  assert.equal(resolveMediaUrl({ media_id: 12 }), "/api/content/media/12/file");

  const media = {
    id: 12, filename: "private.jpg", stored_name: "secret.jpg", mime: "image/jpeg", size: 10,
    width: null, height: null, alt: "Private", caption: "", title: "Private", uploaded_by: 2,
    visibility: "private", access_role: "subscriber", created_at: "", url: "/api/content/media/12/file",
  } satisfies Media;
  assert.deepEqual(mediaReferenceFrom(media), {
    media_id: 12, url: "/api/content/media/12/file", alt: "Private", visibility: "private",
  });
  assert.equal(validateMediaReference({ media_id: 0, url: "/uploads/x.jpg" }), "Invalid media reference.");
  assert.equal(validateMediaReference({ url: "/uploads/legacy.jpg", alt: "Legacy" }), null);
  assert.equal(validateMediaReference(null), "Invalid media reference.");
});

test("layout and section rendering resolves references and stops recursive cycles", () => {
  const reusable = layout(5, "landing", [paragraph]);
  const blocks: Block[] = [
    reference("whole", 5, "landing"),
    { id: "section", type: "section", attrs: { layout_id: 5, machine_name: "landing", section_id: "main", section_machine_name: "main" } },
  ];
  const html = renderToStaticMarkup(React.createElement(RenderBlocks, { blocks, layouts: [reusable] }));
  assert.equal((html.match(/Hello/g) || []).length, 2);
  assert.equal(blocksToPlainText(blocks, [reusable]), "Hello Hello");

  const cyclic = layout(6, "cycle", [reference("loop", 6, "cycle")]);
  const cycleHtml = renderToStaticMarkup(React.createElement(RenderBlocks, { blocks: [reference("start", 6, "cycle")], layouts: [cyclic] }));
  assert.equal(cycleHtml.includes("Hello"), false);
  assert.equal(blocksToPlainText([reference("start", 6, "cycle")], [cyclic]), "");
});

test("entity and field permissions preserve managers and owners, honor role lists, and fail closed", () => {
  const author = user(7, "author");
  const editor = user(8, "editor");
  const outsider = user(9, "contributor");
  assert.equal(canAccessEntity(editor, "edit", { access: { edit_roles: ["administrator"] }, ownerUserId: 7 }), true);
  assert.equal(canAccessEntity(author, "edit", { ownerUserId: 7 }), true);
  assert.equal(canAccessEntity(outsider, "edit", { ownerUserId: 7 }), false);
  assert.equal(canAccessEntity(outsider, "view", { access: { view_roles: ["contributor"] }, ownerUserId: 7 }), true);
  assert.equal(canAccessEntity(author, "edit", { access: { edit_roles: ["administrator"], owner_edit: false }, ownerUserId: 7 }), false);
  assert.equal(canAccessEntity(editor, "edit", { access: { edit_role: ["editor"] }, ownerUserId: 7 }), false);
  assert.equal(parseAccessRules('{"edit_roles":["editor"],"owner_edit":true}').valid, true);
  assert.equal(canAccessField(author, "edit", { access: { edit_roles: ["author"] }, entityOwnerUserId: 99 }), true);
  assert.equal(canAccessField(author, "view", { access: { view_roles: [] }, entityOwnerUserId: 7 }), true);
  assert.equal(canAccessField(author, "view", { access: { view_roles: [], owner_view: false }, entityOwnerUserId: 7 }), false);
  assert.equal(parseAccessRules({ roles: { view_roles: ["author"], owner_edit: false } }).valid, true);
  assert.equal(parseAccessRules({ roles: { unknown: true } }).valid, false);
  assert.equal(parseAccessRules({ roles: { roles: {} } }).valid, false);
  assert.equal(parseAccessRules({ owner: "yes" }).valid, false);
  assert.equal(canAccessEntity(editor, "edit", { access: { roles: { unknown: true } }, ownerUserId: 8 }), false);
  assert.equal(canAccessEntity(author, "view", { access: { owner: false, owner_view: true }, ownerUserId: 7 }), true);
  assert.equal(canAccessEntity(author, "edit", { access: { owner: false, owner_view: true }, ownerUserId: 7 }), false);
  assert.equal(canAccessEntity(author, "delete", { access: { owners: true, owner_edit: false }, ownerUserId: 7 }), true);
  assert.equal(canAccessEntity(author, "edit", { access: { owners: true, owner_edit: false }, ownerUserId: 7 }), false);
});

test("private media viewing requires a session and the configured role or ownership", () => {
  const base = {
    id: 12, filename: "private.jpg", stored_name: "secret.jpg", mime: "image/jpeg", size: 10,
    width: null, height: null, alt: "", caption: "", title: "", uploaded_by: 2,
    visibility: "private" as const, access_role: "subscriber" as const, created_at: "", url: "",
  };
  assert.equal(canViewMedia(null, base), false);
  assert.equal(canViewMedia(user(2, "contributor"), base), true);
  assert.equal(canViewMedia(user(3, "subscriber"), base), true);
  assert.equal(canViewMedia(user(4, "author"), base), true);
  assert.equal(canViewMedia(user(5, "contributor"), { ...base, access_role: "author" }), false);
  assert.equal(canViewMedia(user(6, "editor"), base), true);
  assert.equal(canViewMedia(null, { ...base, visibility: "public" }), true);
  assert.equal(canViewMedia(user(5, "contributor"), { ...base, access_role: "editor" }), false);
});

test("transition permission combines entity ownership, workflow min_role, and canPublish", () => {
  const contributor = user(3, "contributor");
  const author = user(4, "author");
  assert.equal(canTransition({ user: contributor, minRole: "contributor", entityOwnerUserId: 3, destinationPublished: false }), true);
  assert.equal(canTransition({ user: contributor, minRole: "contributor", entityOwnerUserId: 3, destinationPublished: true }), false);
  assert.equal(canTransition({ user: contributor, minRole: "author", entityOwnerUserId: 3, destinationPublished: false }), false);
  assert.equal(canTransition({ user: author, minRole: "author", entityOwnerUserId: 99, destinationPublished: true }), false);
  assert.equal(canTransition({ user: author, minRole: "author", entityOwnerUserId: 4, entityAccess: { owner_edit: false }, destinationPublished: true }), false);
});

test("layout validation keeps independent block errors and rejects coerced metadata", () => {
  const result = validateLayoutRegions([{ ...region, blocks: [
    { id: "bad", type: "unknown", attrs: {} },
    paragraph,
  ] }]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.regions[0].blocks, [paragraph]);

  const coerced = validateLayoutInput({ machine_name: "landing", label: { text: "Landing" }, description: {}, regions: [region] });
  assert.equal(coerced.ok, false);
  assert.match(coerced.errors.join(" "), /label must|label is required/);
  assert.match(coerced.errors.join(" "), /description must be text/);
});

test("reusable layouts render recursively, repeat in siblings, and stop reference cycles", () => {
  const first = layout(1, "first", [
    { id: "first_text", type: "paragraph", attrs: { text: "First" } },
    reference("to_second", 2, "second"),
  ]);
  const second = layout(2, "second", [
    { id: "second_text", type: "paragraph", attrs: { text: "Second" } },
    { id: "back_to_first", type: "section", attrs: {
      layout_id: 1, machine_name: "first", section_id: "main", section_machine_name: "main",
    } },
  ]);
  const blocks = [reference("first_a", 1, "first"), reference("first_b", 1, "first")];
  const html = renderToStaticMarkup(React.createElement(RenderBlocks, { blocks, layouts: [first, second] }));
  assert.equal((html.match(/data-layout="first"/g) || []).length, 2);
  assert.equal((html.match(/data-layout="second"/g) || []).length, 2);
  assert.match(html, />First</);
  assert.match(html, />Second</);
  assert.equal(blocksToPlainText(blocks, [first, second]), "First Second First Second");

  const self = layout(3, "self", [
    { id: "self_text", type: "paragraph", attrs: { text: "Once" } },
    reference("self_ref", 3, "self"),
  ]);
  const selfHtml = renderToStaticMarkup(React.createElement(RenderBlocks, { blocks: [reference("root", 3, "self")], layouts: [self] }));
  assert.equal((selfHtml.match(/>Once</g) || []).length, 1);
  assert.equal(blocksToPlainText([reference("root", 3, "self")], [self]), "Once");
});

test("media delivery keeps private references on the authorized ID endpoint and enforces role access", () => {
  assert.equal(resolveMediaUrl({ media_id: 12, url: "/uploads/do-not-use.jpg", visibility: "private" }), "/api/content/media/12/file");
  const media: Media = {
    id: 12, filename: "private.jpg", stored_name: "secret.jpg", mime: "image/jpeg", size: 10,
    width: null, height: null, alt: "", caption: "", title: "", uploaded_by: 7,
    visibility: "private", access_role: "author", created_at: "",
  };
  assert.equal(canViewMedia(null, media), false);
  assert.equal(canViewMedia(user(8, "subscriber"), media), false);
  assert.equal(canViewMedia(user(9, "author"), media), true);
  assert.equal(canViewMedia(user(10, "editor"), media), true);
  assert.equal(canViewMedia(user(7, "contributor"), media), true);
  assert.equal(canViewMedia(null, { ...media, visibility: "public" }), true);
});

test("ACL parsing rejects nested typos and explicit owner restrictions override broad owner access", () => {
  assert.equal(parseAccessRules({ roles: { edit_role: ["editor"] } }).valid, false);
  assert.equal(parseAccessRules({ roles: { roles: ["editor"] } }).valid, false);
  const author = user(7, "author");
  assert.equal(canAccessEntity(author, "edit", { access: { owner: true, owner_edit: false }, ownerUserId: 7 }), false);
  assert.equal(canAccessEntity(author, "view", { access: { owner: false, owner_view: true }, ownerUserId: 7 }), true);
  assert.equal(canAccessEntity(user(8, "editor"), "edit", { access: { unknown: true }, ownerUserId: 8 }), false);
  assert.equal(canTransition({ user: author, minRole: "invalid", entityOwnerUserId: 7 }), false);
});

test("required field validation only considers own payload properties", () => {
  const field: DcField = {
    id: 1, content_type_id: 1, machine_name: "constructor", label: "Constructor", description: "",
    field_type: "text", cardinality: 1, required: 1, settings: { max_length: 255 }, access: {}, position: 0, created_at: "",
  };
  const missing = validateFieldValues([field], {});
  assert.equal(missing.ok, false);
  assert.equal(Object.prototype.hasOwnProperty.call(missing.errors, "constructor"), true);
  assert.deepEqual(missing.errors.constructor, ["This field is required."]);
  assert.equal(validateFieldValues([field], { constructor: "supplied" }).ok, true);
});
