// The desktop app's own settings folder. It is named by the app id, not by productName: an earlier app of ours is also called
// SevaBots, and an unpackaged run takes its folder from package.json, so either could open another installed app's settings.
import path from "node:path";

export const USER_DATA_NAME = "org.sevabots.app";

/** Call before anything reads userData. A --user-data-dir switch (tests, a second profile) wins. */
export function useOwnUserDataDir(app) {
  if (app.commandLine.hasSwitch("user-data-dir")) return;
  app.setPath("userData", path.join(app.getPath("appData"), USER_DATA_NAME));
}
