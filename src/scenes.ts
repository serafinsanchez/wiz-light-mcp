export const SCENES: ReadonlyMap<number, string> = new Map([
  [1, "Ocean"],
  [2, "Romance"],
  [3, "Sunset"],
  [4, "Party"],
  [5, "Fireplace"],
  [6, "Cozy"],
  [7, "Forest"],
  [8, "Pastel Colors"],
  [9, "Wake Up"],
  [10, "Bedtime"],
  [11, "Warm White"],
  [12, "Daylight"],
  [13, "Cool White"],
  [14, "Night Light"],
  [15, "Focus"],
  [16, "Relax"],
  [17, "True Colors"],
  [18, "TV Time"],
  [19, "Plant Growth"],
  [20, "Spring"],
  [21, "Summer"],
  [22, "Fall"],
  [23, "Deep Dive"],
  [24, "Jungle"],
  [25, "Mojito"],
  [26, "Club"],
  [27, "Christmas"],
  [28, "Halloween"],
  [29, "Candlelight"],
  [30, "Golden White"],
  [31, "Pulse"],
  [32, "Steampunk"],
  [33, "Diwali"],
  [34, "White"],
  [35, "Alarm"],
  [36, "Snowy Sky"],
  [40, "Dim-to-Warm"],
  [1000, "Rhythm"],
]);

// "Wake Up", "wake-up" and "wakeup" are the same scene.
const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

const SCENE_BY_NAME = new Map([...SCENES].map(([id, name]) => [normalize(name), id]));

/** Accepts a scene name or a numeric ID in string form. */
export function resolveSceneId(scene: string): number | undefined {
  const trimmed = scene.trim();
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    return SCENES.has(id) ? id : undefined;
  }
  return SCENE_BY_NAME.get(normalize(trimmed));
}

export function listScenes(): Array<{ id: number; name: string }> {
  return [...SCENES].map(([id, name]) => ({ id, name }));
}
