import { SCENE_SCHEMA_VERSION } from "../shared/types.js";

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function migrateSceneV1ToV2(sceneValue: unknown): JsonRecord {
  if (!isRecord(sceneValue) || sceneValue.schemaVersion !== 1) {
    throw new Error("Version 1 document contains an invalid scene");
  }
  const scene = structuredClone(sceneValue);
  if (!isRecord(scene.nodes) || !isRecord(scene.componentFamilies)) {
    throw new Error("Version 1 scene is missing nodes or component families");
  }

  for (const [id, nodeValue] of Object.entries(scene.nodes)) {
    if (!isRecord(nodeValue)) {
      throw new Error(`Version 1 scene contains an invalid node ${id}`);
    }
    nodeValue.constraints = { horizontal: "left", vertical: "top" };
    nodeValue.instanceOverrides = {};
  }
  for (const [id, familyValue] of Object.entries(scene.componentFamilies)) {
    if (!isRecord(familyValue)) {
      throw new Error(`Version 1 scene contains an invalid component family ${id}`);
    }
    familyValue.properties = {};
  }
  scene.schemaVersion = 2;
  return scene;
}

function migrateSceneV2ToV3(sceneValue: unknown): JsonRecord {
  if (!isRecord(sceneValue) || sceneValue.schemaVersion !== 2) {
    throw new Error("Version 2 document contains an invalid scene");
  }
  const scene = structuredClone(sceneValue);
  if (
    !isRecord(scene.nodes) ||
    !isRecord(scene.componentFamilies) ||
    scene.connectors !== undefined
  ) {
    throw new Error("Version 2 scene has an invalid connector boundary");
  }
  scene.connectors = {};
  scene.schemaVersion = 3;
  return scene;
}

function migrateSceneV3ToV4(sceneValue: unknown): JsonRecord {
  if (!isRecord(sceneValue) || sceneValue.schemaVersion !== 3) {
    throw new Error("Version 3 document contains an invalid scene");
  }
  const scene = structuredClone(sceneValue);
  if (!isRecord(scene.nodes) || !isRecord(scene.connectors)) {
    throw new Error("Version 3 scene is missing nodes or connectors");
  }
  scene.figureSources = {};
  scene.schemaVersion = 4;
  return scene;
}

function migrateSceneV4ToV5(sceneValue: unknown): JsonRecord {
  if (!isRecord(sceneValue) || sceneValue.schemaVersion !== 4) {
    throw new Error("Version 4 document contains an invalid scene");
  }
  const scene = structuredClone(sceneValue);
  if (!isRecord(scene.nodes) || !isRecord(scene.figureSources)) {
    throw new Error("Version 4 scene is missing nodes or figure sources");
  }
  scene.captureSources = {};
  scene.schemaVersion = SCENE_SCHEMA_VERSION;
  return scene;
}

function migrateScene(scene: unknown, version: 1 | 2 | 3 | 4): JsonRecord {
  const version3 =
    version === 1
      ? migrateSceneV2ToV3(migrateSceneV1ToV2(scene))
      : version === 2
        ? migrateSceneV2ToV3(scene)
        : scene;
  const version4 = version === 4 ? version3 : migrateSceneV3ToV4(version3);
  return migrateSceneV4ToV5(version4);
}

export function migrateDocument(value: unknown): {
  value: unknown;
  migrated: boolean;
} {
  if (!isRecord(value)) return { value, migrated: false };
  if (value.schemaVersion === SCENE_SCHEMA_VERSION) {
    return { value, migrated: false };
  }
  if (
    value.schemaVersion !== 1 &&
    value.schemaVersion !== 2 &&
    value.schemaVersion !== 3 &&
    value.schemaVersion !== 4
  ) {
    throw new Error(`Unsupported document schema ${String(value.schemaVersion)}`);
  }

  const sourceVersion = value.schemaVersion;
  const document = structuredClone(value);
  document.schemaVersion = SCENE_SCHEMA_VERSION;
  document.scene = migrateScene(document.scene, sourceVersion);
  for (const lane of ["undo", "redo"] as const) {
    if (!Array.isArray(document[lane])) {
      throw new Error(`Version ${sourceVersion} document is missing ${lane} history`);
    }
    document[lane] = document[lane].map((snapshot, index) => {
      if (!isRecord(snapshot)) {
        throw new Error(
          `Version ${sourceVersion} ${lane} snapshot ${index} is invalid`,
        );
      }
      return {
        ...snapshot,
        scene: migrateScene(snapshot.scene, sourceVersion),
      };
    });
  }
  return { value: document, migrated: true };
}
