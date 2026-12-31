import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { USER_DATA_NAME, useOwnUserDataDir } from "./user-data-dir.mjs";

const fakeApp = (switches = []) => {
  const paths = { appData: path.join("/home", "appData"), userData: path.join("/home", "appData", "SevaBots") };
  return { paths, commandLine: { hasSwitch: name => switches.includes(name) }, getPath: name => paths[name], setPath: (name, value) => { paths[name] = value; } };
};

test("the app keeps its settings in its own folder, not one another installed app uses", () => {
  const app = fakeApp();
  useOwnUserDataDir(app);
  assert.equal(app.paths.userData, path.join("/home", "appData", "org.sevabots.app"));
  for (const taken of ["SevaBots", "OpenMausBot", "openmausbot"]) assert.notEqual(USER_DATA_NAME.toLowerCase(), taken.toLowerCase());
});

test("a --user-data-dir switch wins", () => {
  const app = fakeApp(["user-data-dir"]);
  useOwnUserDataDir(app);
  assert.equal(app.paths.userData, path.join("/home", "appData", "SevaBots"));
});

test("boot sets the folder before anything reads it", () => {
  const boot = fs.readFileSync(new URL("./boot.mjs", import.meta.url), "utf8");
  const set = boot.indexOf("useOwnUserDataDir(app)");
  assert.ok(set > 0 && set < boot.indexOf('getPath("userData")') && set < boot.indexOf('import("./main.mjs")'));
});
