import {
  SCENE_SCHEMA_VERSION,
  makeConnector,
  makeNode,
  type CanvasDocument,
  type Scene,
  type SceneNode,
} from "../shared/types.js";
import { emptyScene, validateScene } from "./scene.js";

function add(scene: Scene, node: SceneNode, parentId: string | null = null): void {
  node.parentId = parentId;
  scene.nodes[node.id] = node;
  if (parentId) scene.nodes[parentId].children.push(node.id);
  else scene.rootIds.push(node.id);
}

export function createDemoDocument(): CanvasDocument {
  const scene = emptyScene();
  scene.componentFamilies["family-primary-button"] = {
    id: "family-primary-button",
    name: "Primary button",
    variants: ["component-button-web", "component-button-ios"],
    properties: {
      label: {
        id: "label",
        name: "Label",
        type: "text",
        defaultValue: "Continue",
        bindings: {
          "component-button-web": { nodeId: "component-button-web" },
          "component-button-ios": { nodeId: "component-button-ios" },
        },
      },
    },
  };

  add(
    scene,
    makeNode({
      id: "web-frame",
      name: "Web / Collection",
      type: "Frame",
      x: 100,
      y: 100,
      width: 680,
      height: 720,
      platform: "web",
      style: {
        fill: "#f7f7f6",
        borderColor: "#cfd2d4",
        borderWidth: 1,
        radius: 10,
      },
      layout: { clip: true },
    }),
  );
  add(
    scene,
    makeNode({
      id: "web-header",
      name: "Header stack",
      type: "Stack",
      x: 0,
      y: 0,
      width: 680,
      height: 70,
      platform: "web",
      layout: {
        mode: "horizontal",
        gap: 20,
        padding: 24,
        align: "center",
      },
      style: {
        fill: "#ffffff",
        borderColor: "#e0e1e2",
        borderWidth: 1,
      },
    }),
    "web-frame",
  );
  add(
    scene,
    makeNode({
      id: "web-logo",
      name: "Kannstöperi",
      type: "Text",
      width: 230,
      height: 22,
      platform: "web",
      content: { text: "KANNSTÖPERI" },
      style: { color: "#24211f", fontSize: 14, fontWeight: 700 },
    }),
    "web-header",
  );
  add(
    scene,
    makeNode({
      id: "web-nav",
      name: "Navigation",
      type: "Text",
      width: 382,
      height: 22,
      platform: "web",
      content: { text: "Collection      Process      About" },
      style: {
        color: "#66625e",
        fontSize: 12,
        textAlign: "right",
      },
    }),
    "web-header",
  );

  add(
    scene,
    makeNode({
      id: "web-content",
      name: "Collection stack",
      type: "Stack",
      x: 44,
      y: 104,
      width: 592,
      height: 520,
      platform: "web",
      layout: { mode: "vertical", gap: 18, align: "start" },
    }),
    "web-frame",
  );
  add(
    scene,
    makeNode({
      id: "web-hero",
      name: "Hero media",
      type: "Shape",
      width: 592,
      height: 198,
      platform: "web",
      layout: { sizingX: "fill" },
      style: {
        fill: "#d8d0c5",
        color: "#25211e",
        radius: 6,
        fontSize: 28,
        fontWeight: 680,
      },
      content: {
        text: "Objects with weight\nand quiet purpose.\n\nCast locally · Stockholm",
      },
    }),
    "web-content",
  );
  add(
    scene,
    makeNode({
      id: "web-collection-title",
      name: "Collection title",
      type: "Text",
      width: 592,
      height: 28,
      platform: "web",
      layout: { sizingX: "fill" },
      style: { color: "#24282d", fontSize: 17, fontWeight: 650 },
      content: { text: "Current collection" },
    }),
    "web-content",
  );
  add(
    scene,
    makeNode({
      id: "web-product-row",
      name: "Product stack",
      type: "Stack",
      width: 592,
      height: 142,
      platform: "web",
      layout: {
        mode: "horizontal",
        gap: 12,
        align: "stretch",
        sizingX: "fill",
      },
    }),
    "web-content",
  );
  [
    ["web-product-cup", "Stone cup\n780 SEK", "#c7b8a4"],
    ["web-product-tray", "Low tray\n1 280 SEK", "#b7c0c3"],
    ["web-product-weight", "Desk weight\n640 SEK", "#c2b7af"],
  ].forEach(([id, text, fill]) => {
    add(
      scene,
      makeNode({
        id,
        name: text.split("\n")[0],
        type: "Shape",
        width: 189,
        height: 142,
        platform: "web",
        style: {
          fill,
          color: "#282a2c",
          radius: 5,
          fontSize: 12,
          fontWeight: 550,
        },
        content: { text },
      }),
      "web-product-row",
    );
  });
  add(
    scene,
    makeNode({
      id: "web-button-instance",
      name: "Primary button instance",
      type: "Instance",
      width: 160,
      height: 44,
      platform: "web",
      componentFamily: "family-primary-button",
      componentVariant: "web",
      componentSourceId: "component-button-web",
      instanceOverrides: { label: "View collection" },
      content: { text: "View collection" },
      style: {
        fill: "#252a30",
        color: "#ffffff",
        radius: 7,
        fontSize: 13,
        fontWeight: 650,
        textAlign: "center",
      },
    }),
    "web-content",
  );
  add(
    scene,
    makeNode({
      id: "web-free-note",
      name: "Review note",
      type: "Shape",
      x: 500,
      y: 632,
      width: 142,
      height: 58,
      platform: "web",
      style: {
        fill: "#f7e9a8",
        color: "#574c19",
        borderColor: "#d7c65f",
        borderWidth: 1,
        radius: 6,
        fontSize: 11,
        fontWeight: 550,
      },
      content: { text: "Free object\nReview product order" },
    }),
    "web-frame",
  );

  add(
    scene,
    makeNode({
      id: "ios-frame",
      name: "iOS / Product detail",
      type: "Frame",
      x: 850,
      y: 100,
      width: 390,
      height: 760,
      platform: "ios",
      style: {
        fill: "#f7f7f8",
        borderColor: "#cdd1d5",
        borderWidth: 1,
        radius: 38,
      },
      layout: { clip: true },
    }),
  );
  add(
    scene,
    makeNode({
      id: "ios-stack",
      name: "Product detail stack",
      type: "Stack",
      x: 24,
      y: 58,
      width: 342,
      height: 650,
      platform: "ios",
      layout: { mode: "vertical", gap: 14, align: "start" },
    }),
    "ios-frame",
  );
  add(
    scene,
    makeNode({
      id: "ios-back",
      name: "Back",
      type: "Text",
      width: 342,
      height: 24,
      platform: "ios",
      layout: { sizingX: "fill" },
      content: { text: "‹  Collection" },
      style: { color: "#32373d", fontSize: 14, fontWeight: 550 },
    }),
    "ios-stack",
  );
  add(
    scene,
    makeNode({
      id: "ios-media",
      name: "Hero media",
      type: "Shape",
      width: 342,
      height: 300,
      platform: "ios",
      layout: { sizingX: "fill" },
      style: { fill: "#c9bdb1", radius: 9 },
    }),
    "ios-stack",
  );
  add(
    scene,
    makeNode({
      id: "ios-kind",
      name: "Product kind",
      type: "Text",
      width: 342,
      height: 18,
      platform: "ios",
      content: { text: "CAST OBJECT 04" },
      style: { color: "#767d85", fontSize: 11, fontWeight: 700 },
    }),
    "ios-stack",
  );
  add(
    scene,
    makeNode({
      id: "ios-title",
      name: "Product title",
      type: "Text",
      width: 342,
      height: 40,
      platform: "ios",
      content: { text: "Low tray" },
      style: { color: "#20242a", fontSize: 29, fontWeight: 700 },
    }),
    "ios-stack",
  );
  add(
    scene,
    makeNode({
      id: "ios-copy",
      name: "Product description",
      type: "Text",
      width: 342,
      height: 50,
      platform: "ios",
      content: {
        text: "A shallow cast form for the small things\nthat otherwise disappear.",
      },
      style: { color: "#5d646d", fontSize: 14 },
    }),
    "ios-stack",
  );
  add(
    scene,
    makeNode({
      id: "ios-price",
      name: "Price",
      type: "Text",
      width: 342,
      height: 24,
      platform: "ios",
      content: { text: "1 280 SEK" },
      style: { color: "#30353b", fontSize: 15, fontWeight: 600 },
    }),
    "ios-stack",
  );
  add(
    scene,
    makeNode({
      id: "ios-button-instance",
      name: "Primary button instance",
      type: "Instance",
      width: 342,
      height: 52,
      platform: "ios",
      layout: { sizingX: "fill" },
      componentFamily: "family-primary-button",
      componentVariant: "ios",
      componentSourceId: "component-button-ios",
      instanceOverrides: { label: "Add to collection" },
      content: { text: "Add to collection" },
      style: {
        fill: "#252a30",
        color: "#ffffff",
        radius: 14,
        fontSize: 17,
        fontWeight: 650,
        textAlign: "center",
      },
    }),
    "ios-stack",
  );

  add(
    scene,
    makeNode({
      id: "audit-frame",
      name: "Vibe Relay / Audit + alternative",
      type: "Frame",
      x: 1310,
      y: 100,
      width: 760,
      height: 720,
      platform: "web",
      style: {
        fill: "#f4f5f6",
        borderColor: "#ced2d6",
        borderWidth: 1,
        radius: 10,
      },
      layout: { clip: true },
    }),
  );
  add(
    scene,
    makeNode({
      id: "audit-header",
      name: "Audit header",
      type: "Stack",
      x: 0,
      y: 0,
      width: 760,
      height: 70,
      platform: "web",
      layout: { mode: "horizontal", gap: 16, padding: 24, align: "center" },
      style: {
        fill: "#ffffff",
        borderColor: "#dde0e3",
        borderWidth: 1,
      },
    }),
    "audit-frame",
  );
  add(
    scene,
    makeNode({
      id: "audit-title",
      name: "Audit title",
      type: "Text",
      width: 420,
      height: 22,
      platform: "web",
      content: { text: "Vibe Relay · product detail" },
      style: { color: "#20252a", fontSize: 14, fontWeight: 650 },
    }),
    "audit-header",
  );
  add(
    scene,
    makeNode({
      id: "audit-state",
      name: "Audit state",
      type: "Text",
      width: 276,
      height: 22,
      platform: "web",
      content: { text: "REFERENCE  →  EDITABLE" },
      style: {
        color: "#4f7183",
        fontSize: 11,
        fontWeight: 700,
        textAlign: "right",
      },
    }),
    "audit-header",
  );
  add(
    scene,
    makeNode({
      id: "audit-columns",
      name: "Comparison stack",
      type: "Stack",
      x: 28,
      y: 96,
      width: 704,
      height: 584,
      platform: "web",
      layout: { mode: "horizontal", gap: 24, align: "stretch" },
    }),
    "audit-frame",
  );
  add(
    scene,
    makeNode({
      id: "reference-stack",
      name: "Existing surface",
      type: "Stack",
      width: 330,
      height: 584,
      platform: "web",
      layout: { mode: "vertical", gap: 12, align: "stretch" },
    }),
    "audit-columns",
  );
  add(
    scene,
    makeNode({
      id: "reference-label",
      name: "Reference label",
      type: "Text",
      width: 330,
      height: 22,
      platform: "web",
      content: { text: "EXISTING IMAGE" },
      style: { color: "#777f88", fontSize: 11, fontWeight: 700 },
    }),
    "reference-stack",
  );
  add(
    scene,
    makeNode({
      id: "reference-image",
      name: "Imported screenshot",
      type: "Image",
      width: 330,
      height: 444,
      platform: "web",
      layout: { sizingX: "fill" },
      style: {
        fill: "#dadde0",
        borderColor: "#c4c8cc",
        borderWidth: 1,
        radius: 7,
      },
      content: {
        src: "/kannstoperi-reference.svg",
        alt: "Imported Kannstöperi product detail reference",
      },
    }),
    "reference-stack",
  );
  add(
    scene,
    makeNode({
      id: "audit-note",
      name: "Audit findings",
      type: "Text",
      width: 330,
      height: 82,
      platform: "web",
      content: {
        text: "Audit\n• Product hierarchy competes with navigation\n• CTA loses weight below the description",
      },
      style: { color: "#565d65", fontSize: 12, fontWeight: 500 },
    }),
    "reference-stack",
  );
  add(
    scene,
    makeNode({
      id: "alternative-stack",
      name: "Editable alternative",
      type: "Stack",
      width: 350,
      height: 584,
      platform: "web",
      layout: {
        mode: "vertical",
        gap: 14,
        padding: 18,
        align: "stretch",
      },
      style: {
        fill: "#ffffff",
        borderColor: "#d9dcdf",
        borderWidth: 1,
        radius: 8,
      },
    }),
    "audit-columns",
  );
  add(
    scene,
    makeNode({
      id: "alternative-label",
      name: "Alternative label",
      type: "Text",
      width: 314,
      height: 22,
      platform: "web",
      content: { text: "EDITABLE ALTERNATIVE" },
      style: { color: "#4f7183", fontSize: 11, fontWeight: 700 },
    }),
    "alternative-stack",
  );
  add(
    scene,
    makeNode({
      id: "alternative-media",
      name: "Alternative media",
      type: "Shape",
      width: 314,
      height: 258,
      platform: "web",
      style: { fill: "#c9bdb1", radius: 7 },
    }),
    "alternative-stack",
  );
  add(
    scene,
    makeNode({
      id: "alternative-title",
      name: "Alternative title",
      type: "Text",
      width: 314,
      height: 42,
      platform: "web",
      content: { text: "Low tray" },
      style: { color: "#20242a", fontSize: 27, fontWeight: 700 },
    }),
    "alternative-stack",
  );
  add(
    scene,
    makeNode({
      id: "alternative-copy",
      name: "Alternative copy",
      type: "Text",
      width: 314,
      height: 48,
      platform: "web",
      content: {
        text: "A shallow cast form for keys, tools,\nand the objects kept close.",
      },
      style: { color: "#5d646d", fontSize: 13 },
    }),
    "alternative-stack",
  );
  add(
    scene,
    makeNode({
      id: "alternative-button",
      name: "Alternative action",
      type: "Instance",
      width: 314,
      height: 44,
      platform: "web",
      layout: { sizingX: "fill" },
      componentFamily: "family-primary-button",
      componentVariant: "web",
      componentSourceId: "component-button-web",
      instanceOverrides: { label: "Add to collection · 1 280 SEK" },
      content: { text: "Add to collection · 1 280 SEK" },
      style: {
        fill: "#252a30",
        color: "#ffffff",
        radius: 7,
        fontSize: 13,
        fontWeight: 650,
        textAlign: "center",
      },
    }),
    "alternative-stack",
  );

  add(
    scene,
    makeNode({
      id: "component-shelf",
      name: "Component variants",
      type: "Frame",
      x: 100,
      y: 930,
      width: 600,
      height: 180,
      platform: "shared",
      style: {
        fill: "#f3f4f5",
        borderColor: "#d2d6da",
        borderWidth: 1,
        radius: 10,
      },
    }),
  );
  add(
    scene,
    makeNode({
      id: "component-shelf-title",
      name: "Component family label",
      type: "Text",
      x: 24,
      y: 22,
      width: 552,
      height: 22,
      platform: "shared",
      content: { text: "Primary button family · explicit platform variants" },
      style: { color: "#575e66", fontSize: 12, fontWeight: 650 },
    }),
    "component-shelf",
  );
  add(
    scene,
    makeNode({
      id: "component-button-web",
      name: "Primary button · Web",
      type: "Component",
      x: 24,
      y: 78,
      width: 244,
      height: 44,
      platform: "web",
      componentFamily: "family-primary-button",
      componentVariant: "web",
      content: { text: "Web button" },
      style: {
        fill: "#252a30",
        color: "#ffffff",
        radius: 7,
        fontSize: 13,
        fontWeight: 650,
        textAlign: "center",
      },
    }),
    "component-shelf",
  );
  add(
    scene,
    makeNode({
      id: "component-button-ios",
      name: "Primary button · iOS",
      type: "Component",
      x: 324,
      y: 74,
      width: 252,
      height: 52,
      platform: "ios",
      componentFamily: "family-primary-button",
      componentVariant: "ios",
      content: { text: "iOS button" },
      style: {
        fill: "#252a30",
        color: "#ffffff",
        radius: 14,
        fontSize: 17,
        fontWeight: 650,
        textAlign: "center",
      },
    }),
    "component-shelf",
  );

  add(
    scene,
    makeNode({
      id: "relay-flow",
      name: "Design relay / Photo to editable draft",
      type: "Frame",
      x: 1310,
      y: 900,
      width: 760,
      height: 500,
      platform: "shared",
      style: {
        fill: "#202328",
        borderColor: "#424850",
        borderWidth: 1,
        radius: 10,
      },
      layout: { mode: "free", clip: true },
    }),
  );
  [
    {
      id: "relay-start",
      name: "Start",
      x: 42,
      y: 190,
      width: 112,
      height: 56,
      text: "Photo",
      fill: "#d8d0c5",
    },
    {
      id: "relay-draft",
      name: "Draft flow",
      x: 214,
      y: 174,
      width: 142,
      height: 88,
      text: "Vibe Canvas\neditable draft",
      fill: "#c8d8df",
    },
    {
      id: "relay-decision",
      name: "Review decision",
      x: 430,
      y: 174,
      width: 142,
      height: 88,
      text: "Flow correct?",
      fill: "#eee1a8",
    },
    {
      id: "relay-ready",
      name: "Ready",
      x: 626,
      y: 190,
      width: 92,
      height: 56,
      text: "Ready",
      fill: "#b9d6c3",
    },
    {
      id: "relay-revise",
      name: "Revise",
      x: 430,
      y: 342,
      width: 142,
      height: 64,
      text: "Revise labels",
      fill: "#e3c1b9",
    },
  ].forEach(({ text, fill, ...item }) =>
    add(
      scene,
      makeNode({
        ...item,
        type: "Shape",
        platform: "shared",
        content: { text },
        style: {
          fill,
          color: "#252a30",
          borderColor: "#ffffff44",
          borderWidth: 1,
          radius: 12,
          fontSize: 13,
          fontWeight: 650,
          textAlign: "center",
        },
      }),
      "relay-flow",
    ),
  );
  [
    makeConnector({
      id: "relay-link-draft",
      name: "Photo to draft",
      scopeId: "relay-flow",
      start: { kind: "magnet", nodeId: "relay-start", magnet: "east" },
      end: { kind: "magnet", nodeId: "relay-draft", magnet: "west" },
      label: { text: "interpret", position: 0.5, offset: -12 },
    }),
    makeConnector({
      id: "relay-link-review",
      name: "Draft to review",
      scopeId: "relay-flow",
      start: { kind: "magnet", nodeId: "relay-draft", magnet: "east" },
      end: { kind: "magnet", nodeId: "relay-decision", magnet: "west" },
      label: { text: "audit", position: 0.5, offset: -12 },
    }),
    makeConnector({
      id: "relay-link-accept",
      name: "Accepted",
      scopeId: "relay-flow",
      start: { kind: "magnet", nodeId: "relay-decision", magnet: "east" },
      end: { kind: "magnet", nodeId: "relay-ready", magnet: "west" },
      label: { text: "yes", position: 0.5, offset: -12 },
      endArrow: "filled-arrow",
    }),
    makeConnector({
      id: "relay-link-reject",
      name: "Needs revision",
      scopeId: "relay-flow",
      start: { kind: "magnet", nodeId: "relay-decision", magnet: "south" },
      end: { kind: "magnet", nodeId: "relay-revise", magnet: "north" },
      label: { text: "no", position: 0.5, offset: 16 },
      stroke: { color: "#d18b7d", width: 2, dash: "dashed" },
    }),
    makeConnector({
      id: "relay-link-loop",
      name: "Revision loop",
      scopeId: "relay-flow",
      start: { kind: "magnet", nodeId: "relay-revise", magnet: "west" },
      end: { kind: "magnet", nodeId: "relay-draft", magnet: "south" },
      label: { text: "try again", position: 0.5, offset: 12 },
    }),
  ].forEach((connector) => {
    scene.connectors[connector.id] = connector;
  });

  validateScene(scene);
  const now = new Date().toISOString();
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    id: "demo",
    name: "Kannstöperi · collection, detail, audit",
    revision: 1,
    createdAt: now,
    updatedAt: now,
    scene,
    undo: [],
    redo: [],
  };
}
