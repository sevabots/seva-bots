import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  BotAvatar,
  InitialsAvatar,
  MausAvatar,
  resolveBotAvatarOutcome,
  type BotAvatarProps,
  type MausAvatarProps,
} from "./Avatar";
import { MASCOT_BODIES } from "../../shared/mascot-bodies";

const render = (props: Partial<MausAvatarProps>) =>
  renderToStaticMarkup(createElement(MausAvatar, { color: "green", animated: false, ...props }));

const renderBot = (bot: Partial<BotAvatarProps["bot"]>) =>
  renderToStaticMarkup(
    createElement(BotAvatar, { bot: { color: "green", ...bot }, animated: false }),
  );

describe("MausAvatar body", () => {
  // The upstream cursor mascot is not shown: a bot with no body, or one still stored as "cursor", wears Gyan Singh's sprite.
  it("wears the default Singh sprite when no body is given, and for a stored cursor body", () => {
    for (const markup of [render({}), render({ bodyId: "cursor" })]) {
      expect(markup).toContain("/singhs/gyan_singh/pet-idle.gif");
      expect(markup).not.toContain(MASCOT_BODIES.cursor.fit);
    }
    expect(render({ bodyId: "kirpa_singh", state: "working" })).toContain("/singhs/kirpa_singh/pet-running.gif");
  });

  it("draws every shape but the Singh sprites with the Open Bot Avatar engine", () => {
    expect(render({ bodyId: "star" })).toContain('data-object-body="star"');
    expect(render({ bodyId: "circle" })).toContain('data-object-body="circle"');
    expect(render({})).not.toContain("data-object-body");
    expect(render({ bodyId: "cursor" })).not.toContain("data-object-body");
    expect(render({ bodyId: "sujan_singh" })).not.toContain("data-object-body");
  });

  it("keeps a Singh sprite as it is under a finish, and still puts a shape on the engine", () => {
    for (const material of ["matte", "metallic", "fluffy"] as const) {
      expect(render({ bodyId: "cursor", material })).toContain("/singhs/gyan_singh/");
      expect(renderBot({ mascotMaterial: material })).toContain("/singhs/gyan_singh/");
      expect(render({ bodyId: "star", material })).toContain('data-object-body="star"');
    }
    expect(render({ material: "matte" }), "a decorative mascot has no body to finish").not.toContain("data-object-body");
  });

  it("paints a flat body in a gradient of its custom colour, and leaves a Singh sprite unpainted", () => {
    const stops = (markup: string) => [...markup.matchAll(/stop-color="([^"]+)"/g)].map((m) => m[1]);
    // An unknown body id still takes the flat gradient renderer (the runtime fallback).
    const flat = (props: Partial<MausAvatarProps>) => render({ bodyId: "hexagram" as MausAvatarProps["bodyId"], ...props });
    expect(stops(flat({ bodyColor: "#123456" }))).toContain("#123456");
    expect(stops(flat({ bodyColor: "not a colour" }))).not.toContain("not a colour");
    expect(stops(render({ bodyColor: "#123456" }))).toEqual([]);
  });

  it("falls back to the cursor for an unknown body", () => {
    // SAFETY: "hexagram" is deliberately not a MascotBodyId, to exercise the runtime fallback for persisted or streamed
    // data.
    expect(render({ bodyId: "hexagram" as MausAvatarProps["bodyId"] })).toContain(
      MASCOT_BODIES.cursor.fit,
    );
  });

  it("paints the flat fallback body with the per-bot gradient, never a flat black fill", () => {
    const markup = render({ bodyId: "hexagram" as MausAvatarProps["bodyId"] });
    expect(markup).not.toContain('fill="#000000"');
    expect(markup).not.toContain("{{GRADIENT}}");
    expect(markup).toContain("url(#");
  });
});

describe("mascot facial feature colors", () => {
  it.each(["white", "black"] as const)("uses %s for both eyes and mouth on every body type", (mascotFaceColor) => {
    const ink = mascotFaceColor === "white" ? "#ffffff" : "#000000";
    for (const mascotBody of ["pumpkin", "vampire", "ghost"] as const) {
      for (const color of ["green", "chrome"] as const) {
        const markup = renderBot({ color, mascotBody, mascotFaceColor });
        expect(markup).toContain(`fill="${ink}"`);
        expect(markup).toContain(`stroke="${ink}"`);
        expect(markup).not.toContain('visibility="hidden"');
      }
    }
  });

  it("cuts the features out of the body when no colour is set", () => {
    expect(renderBot({ color: "chrome", mascotBody: "star", mascotFaceColor: null })).not.toContain("/singhs/");
    for (const markup of [renderBot({ mascotBody: "ghost" }), renderBot({ mascotBody: "pumpkin" })]) {
      expect(markup).toContain("<mask");
      expect(markup).not.toMatch(/stroke="#(?:ffffff|0d0a10)"/);
    }
  });

  it("does not paint features over an uploaded image", () => {
    const markup = renderBot({ mascotFaceColor: "black", avatarUrl: "/api/attachments/photo.png", avatarCrop: "circle" });
    expect(markup).toContain("<img");
    expect(markup).not.toContain("<svg");
  });
});

describe("BotAvatar's two avatar outcomes", () => {
  it("zooms and positions a custom image inside its crop", () => {
    const markup = renderBot({
      avatarUrl: "/api/attachments/cat.webp",
      avatarCrop: "circle",
      avatarZoom: 2,
      avatarFocusX: 0.25,
      avatarFocusY: 0.75,
    });
    expect(markup).toContain("scale(2)");
    expect(markup).toContain("25% 75%");
    expect(markup).toContain("border-radius:50%");
  });

  it("shows the image as it is, with no mascot face painted on it", () => {
    const markup = renderBot({ avatarUrl: "/api/attachments/cat.webp", avatarCrop: "square" });
    expect(markup).toContain("border-radius:0");
    expect(markup).toContain("<img");
    expect(markup).not.toContain("<image");
    expect(markup).not.toContain("radialGradient");
  });

  it("renders the gradient mascot when the crop is mascot, image or not", () => {
    const markup = renderBot({ avatarUrl: "/api/attachments/cat.webp", avatarCrop: "mascot" });
    expect(markup).not.toContain("/api/attachments/cat.webp");
    expect(markup).toContain("/singhs/gyan_singh/pet-idle.gif");
  });

  it("falls back to the gradient mascot when a flat crop has no valid image", () => {
    const markup = renderBot({ avatarUrl: undefined, avatarCrop: "circle" });
    expect(markup).toContain("/singhs/gyan_singh/pet-idle.gif");
    expect(markup).not.toContain("<svg");
  });
});

describe("theme hooks on faces", () => {
  it("marks a bot's picture, its gradient, carved and object mascots, and leaves a decorative mascot unmarked", () => {
    expect(renderBot({ avatarUrl: "/api/attachments/a.png", avatarCrop: "circle" })).toMatch(/<span data-avatar="picture" data-avatar-kind="bot"/);
    // A Singh sprite is one plain image; it carries no theme hook of its own.
    expect(renderBot({})).toMatch(/^<link rel="preload" as="image" href="\/singhs\/gyan_singh\/pet-idle.gif"\/><img /);
    expect(renderBot({ mascotBody: "pumpkin" })).toMatch(/<span data-avatar="mascot" data-avatar-kind="bot"/);
    expect(renderBot({ mascotBody: "ghost" })).toMatch(/<span data-avatar="mascot" data-avatar-kind="bot"/);
    expect(renderBot({ mascotBody: "obj-ghost" })).toMatch(/<span data-avatar="mascot" data-avatar-kind="bot"/);
    expect(render({})).not.toContain("data-avatar");
  });

  it("says which state a bot's custom picture is in, so a theme can show it", () => {
    const picture = (state?: MausAvatarProps["state"]) => renderToStaticMarkup(createElement(BotAvatar, {
      bot: { color: "green", avatarUrl: "/api/attachments/a.png", avatarCrop: "circle" }, animated: false, ...(state ? { state } : {}),
    }));
    expect(picture("working")).toMatch(/data-avatar="picture"[^>]*data-bot-state="working"/);
    expect(picture("thinking")).toContain('data-bot-state="thinking"');
    expect(picture(), "a picture with no state is idle").toContain('data-bot-state="idle"');
  });

  it("puts nothing behind a bot's picture, so a transparent one sits on the page as a mascot does", () => {
    for (const avatarCrop of ["circle", "rounded", "square"] as const) {
      const [frame] = renderBot({ avatarUrl: "/api/attachments/a.png", avatarCrop }).split("<img");
      expect(frame, avatarCrop).toContain("overflow-hidden");
      expect(frame, avatarCrop).not.toMatch(/\bbg-|background/);
    }
  });

  it("marks the person's picture and their initials", () => {
    expect(renderToStaticMarkup(createElement(InitialsAvatar, { initials: "AL", avatarUrl: "/api/attachments/me.png" }))).toMatch(/<img data-avatar="picture" data-avatar-kind="person"/);
    expect(renderToStaticMarkup(createElement(InitialsAvatar, { initials: "AL" }))).toMatch(/<div data-avatar="initials" data-avatar-kind="person"/);
  });
});

describe("resolveBotAvatarOutcome", () => {
  // imageFailed is set by the <img>'s onError, which renderToStaticMarkup never fires, so the decision is a pure
  // function.
  it("falls back to the gradient mascot for an image that failed to load", () => {
    expect(
      resolveBotAvatarOutcome({ avatarCrop: "circle", hasUrl: true, imageFailed: true }),
    ).toBe("gradientMascot");
  });

  it("renders a good flat image flat", () => {
    expect(
      resolveBotAvatarOutcome({ avatarCrop: "rounded", hasUrl: true, imageFailed: false }),
    ).toBe("flatImage");
  });

  it("keeps the mascot crop on the gradient mascot even with a loaded image", () => {
    expect(
      resolveBotAvatarOutcome({ avatarCrop: "mascot", hasUrl: true, imageFailed: false }),
    ).toBe("gradientMascot");
  });

  it("falls back to the gradient mascot when there is no image at all", () => {
    expect(
      resolveBotAvatarOutcome({ avatarCrop: "square", hasUrl: false, imageFailed: false }),
    ).toBe("gradientMascot");
  });
});
