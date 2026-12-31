// The desktop app, with default settings (packaged or not, staging switch off), has no upstream address to contact.
import assert from "node:assert/strict";
import test from "node:test";
import { CLOUD_ORIGIN, STAGING_CLOUD_ORIGIN, cloudTarget } from "./cloud-account.mjs";
import { DEFAULT_COMPANION_CONTROL_PLANE_URL, resolveCompanionControlPlaneURL } from "./companion-account-service.mjs";
import { managedComposioBrokerUrl } from "./managed-composio.mjs";
import { APPIMAGE_URL } from "./package-install-command.mjs";

const UPSTREAM = /(^|\.)(openmausbot\.com|mausbot\.com|mausbot\.cloud|mausbot\.si|[a-z0-9-]+\.fly\.dev|workers\.dev)$/i;
const host = (value) => { try { return new URL(value).hostname; } catch { return ""; } };

test("no default address the desktop app could contact is an upstream host", () => {
  const addresses = {
    CLOUD_ORIGIN,
    STAGING_CLOUD_ORIGIN,
    cloudTarget: cloudTarget({}).origin,
    cloudTargetStaging: cloudTarget({ OMB_CLOUD_STAGING: "1" }).origin,
    companionDefault: DEFAULT_COMPANION_CONTROL_PLANE_URL,
    companionPackaged: resolveCompanionControlPlaneURL({ isPackaged: true, environment: {} }),
    brokerPackaged: managedComposioBrokerUrl(undefined, true),
  };
  for (const [name, value] of Object.entries(addresses)) assert.equal(UPSTREAM.test(host(value)), false, `${name} is ${value}`);
});

test("the Cloud addresses that remain are reserved names that cannot resolve; the rest are empty", () => {
  assert.ok(host(CLOUD_ORIGIN).endsWith(".invalid"));
  assert.ok(host(STAGING_CLOUD_ORIGIN).endsWith(".invalid"));
  assert.equal(DEFAULT_COMPANION_CONTROL_PLANE_URL, "");
  assert.equal(managedComposioBrokerUrl(undefined, true), "");
});

test("no address a person is sent to or the app downloads from names the upstream project, on any host", () => {
  const PATH = /milind-soni|openmausbot|mausbot/i;
  for (const value of [CLOUD_ORIGIN, STAGING_CLOUD_ORIGIN, DEFAULT_COMPANION_CONTROL_PLANE_URL, APPIMAGE_URL, managedComposioBrokerUrl(undefined, true)]) {
    assert.equal(PATH.test(value), false, `${value} names the upstream project`);
  }
});
