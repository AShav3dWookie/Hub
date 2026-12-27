import { test, expect, type Page } from "@playwright/test";

/**
 * The mobile-layout net.
 *
 * Every other spec drives behaviour; this one guards the *shape* of the app on a phone,
 * which is the thing that regressed badly enough to need an overhaul. The project runs
 * `devices["Pixel 7"]` (412x915, ~20:9) — the real target — so these assertions are made
 * at the size that matters rather than at a desktop default.
 *
 * Screenshots land in tests/e2e/.artifacts/screens (gitignored) as a by-product, which is the
 * only way to actually *look* at a CSS change: the jsdom unit suite renders no styles.
 */

/** Every route worth checking, and how to know the SPA has finished rendering it. */
const ROUTES: { path: string; ready: (page: Page) => Promise<unknown> }[] = [
  { path: "/", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  { path: "/search", ready: (p) => p.getByRole("textbox").first().waitFor() },
  { path: "/add", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  { path: "/add/movie", ready: (p) => p.getByRole("textbox").first().waitFor() },
  { path: "/add/album", ready: (p) => p.getByRole("textbox").first().waitFor() },
  { path: "/calendar", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  { path: "/gallery", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  // /albums renders its empty state: the seed fixture creates no albums, which is also why
  // there is no /album/:id here to check.
  { path: "/albums", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  { path: "/entity/1", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  // A real person: id 1 is a movie, and PersonProfile redirects it to /entity/1.
  { path: "/person/2", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  { path: "/settings", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
  { path: "/shopping", ready: (p) => p.getByRole("link", { name: /Sainsbury/ }).waitFor() },
  // The seed's Sainsbury's list (the migrations' main lists are 1, shopping, and 2, to-do): five
  // items, each with its red X.
  { path: "/shopping/3", ready: (p) => p.getByRole("button", { name: "Remove Eggs" }).waitFor() },
  // Renders outside Layout, so it has neither header nor tab bar and needs its own
  // safe-area handling — which is exactly why it is worth checking here.
  { path: "/todo", ready: (p) => p.getByRole("button", { name: "Remove Sort the loft" }).waitFor() },
  // The seed's one pending Jellyfin watch (id 1): the inbox lists it, and its rate screen has
  // the stars and buttons.
  { path: "/watches", ready: (p) => p.getByRole("region", { name: /to rate/i }).getByRole("link").first().waitFor() },
  { path: "/watches/1", ready: (p) => p.getByRole("button", { name: "Don't log" }).waitFor() },
  { path: "/login", ready: (p) => p.getByRole("heading", { level: 1 }).waitFor() },
];

/** A filename-safe stem for a route path: "/add/movie" -> "add-movie", "/" -> "home". */
const slug = (path: string) => path.replace(/^\/$/, "home").replace(/^\//, "").replace(/\//g, "-");

async function open(page: Page, route: (typeof ROUTES)[number]) {
  await page.goto(route.path);
  await route.ready(page);
  // Let fonts and any lazy image settle so the geometry we measure is the final one.
  await page.waitForLoadState("networkidle").catch(() => {});
}

test.describe("mobile layout", () => {
  for (const route of ROUTES) {
    test(`${route.path} fits the viewport width and clears the nav`, async ({ page }) => {
      await open(page, route);
      await page.screenshot({
        path: `tests/e2e/.artifacts/screens/${slug(route.path)}.png`,
        fullPage: true,
      });

      // 1. Nothing may push the page sideways. A single overflowing element makes the
      //    whole app feel broken on a phone, and it is invisible on a desktop viewport.
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        // Name the culprits rather than just failing, or diagnosing this costs an hour.
        culprits: [...document.querySelectorAll<HTMLElement>("body *")]
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 120)),
      }));
      expect(overflow.culprits, `elements overflowing ${route.path}`).toEqual([]);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      // 2. Scrolled to the very bottom, the last interactive element must clear the fixed
      //    tab bar. This is what `pb-24`-style guesswork gets wrong, and it silently
      //    strands a submit button on exactly the screens with the longest forms.
      //
      //    Note it scrolls the page rather than calling scrollIntoView({block:"end"}):
      //    that aligns the element to the *viewport* bottom, which is under the nav by
      //    definition, so it would fail even on a correct layout.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(100);

      const occluded = await page.evaluate(() => {
        const nav = document.querySelector("nav[aria-label='Navigation']");
        const main = document.querySelector("main");
        if (!nav || !main) return null;
        const last = [...main.querySelectorAll<HTMLElement>("a,button,input,select,textarea")]
          .filter((el) => el.getBoundingClientRect().height > 0)
          .at(-1);
        if (!last) return null;
        const rect = last.getBoundingClientRect();
        return {
          hidden: rect.bottom > nav.getBoundingClientRect().top,
          html: last.outerHTML.slice(0, 120),
        };
      });
      if (occluded) {
        expect(occluded.hidden, `last control hidden behind the nav: ${occluded.html}`).toBe(false);
      }
    });
  }

  test("every visible tap target is at least 44px tall", async ({ page }) => {
    // The pill remove buttons are a deliberate 36px: a 44px circle does not fit inside a
    // text pill. Everything else in the app observes the 44px floor.
    const FLOOR = 44;
    const ALLOWED_BELOW = 36;
    const offenders: string[] = [];

    for (const route of ROUTES) {
      await open(page, route);
      const small = await page.evaluate(
        ({ floor, allowed }) =>
          [...document.querySelectorAll<HTMLElement>("a,button,input,select,textarea")]
            .filter((el) => {
              const r = el.getBoundingClientRect();
              if (r.height === 0 || r.width === 0) return false;
              // A disabled control is not a tap target — the read-only star ratings in
              // search results are five 24px buttons that nobody can press.
              if (el.matches(":disabled")) return false;
              // Prose links ("with Alice, Bob", a title inside a card that is itself a
              // link) are inline: the row around them is the tap target, not the word.
              if (getComputedStyle(el).display === "inline") return false;
              return r.height < floor && r.height !== allowed;
            })
            .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 24)}" ${Math.round(el.getBoundingClientRect().height)}px`),
        { floor: FLOOR, allowed: ALLOWED_BELOW },
      );
      offenders.push(...small.map((s) => `${route.path}: ${s}`));
    }

    expect(offenders).toEqual([]);
  });

  test("edit mode keeps the header and the revealed controls inside the viewport", async ({ page }) => {
    // The header grows a fourth control in edit mode (back, title, pencil, settings, and a
    // Log out button when auth is on), and each screen reveals a form the read-only pass
    // above never renders. Neither is measured anywhere else.
    const EDITABLE = ["/entity/1", "/person/2", "/gallery", "/shopping/3"];
    const problems: string[] = [];

    for (const path of EDITABLE) {
      await page.goto(path);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.getByRole("button", { name: "Edit this screen" }).click();
      await expect(page.getByRole("button", { name: "Done editing" })).toBeVisible();
      await page.screenshot({ path: `tests/e2e/.artifacts/screens/${slug(path)}-editing.png`, fullPage: true });

      const found = await page.evaluate(() => {
        const wide = [...document.querySelectorAll<HTMLElement>("body *")]
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 5)
          .map((el) => `overflows: ${el.tagName.toLowerCase()}.${el.className}`.slice(0, 120));
        const small = [...document.querySelectorAll<HTMLElement>("a,button,input,select,textarea")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            if (r.height === 0 || r.width === 0) return false;
            if (el.matches(":disabled")) return false;
            if (getComputedStyle(el).display === "inline") return false;
            return r.height < 44 && r.height !== 36;
          })
          .map((el) => `under 44px: ${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 24)}" ${Math.round(el.getBoundingClientRect().height)}px`);
        return [...wide, ...small];
      });
      problems.push(...found.map((f) => `${path}: ${f}`));
    }

    expect(problems).toEqual([]);
  });

  test("the people tag input's dropdown and pills also meet the 44px floor", async ({ page }) => {
    // A blind spot in the check above: it only measures the *default* state of each route, so
    // it missed three 24px pill remove buttons that render only once a person is tagged, and
    // the create-a-new-person dropdown row, which renders only while typing. Both need their
    // own state to exist on screen at all.
    await page.goto("/add/hang_out");
    const input = page.getByPlaceholder("Add a person");
    await input.fill("Zzz Nobody");

    const createRow = page.getByRole("button", { name: /Create/ });
    await expect(createRow).toBeVisible();
    expect((await createRow.boundingBox())?.height).toBeGreaterThanOrEqual(44);

    await createRow.click();
    const removeButton = page.getByRole("button", { name: /Remove Zzz Nobody/ });
    await expect(removeButton).toBeVisible();
    // Deliberately 36, not 44 — a 44px circle does not fit inside a text pill.
    expect((await removeButton.boundingBox())?.height).toBe(36);
  });

  test("the tab bar's second row opens inside the viewport at the 44px floor", async ({ page }) => {
    // Another state the default pass never renders. The row overlays the page instead of
    // growing --nav-h, so the bar must stay pinned to the bottom with nothing off-screen.
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const nav = page.getByRole("navigation", { name: "Navigation" });
    const closedTop = (await nav.boundingBox())!.y;
    await page.getByRole("button", { name: "More tabs" }).click();
    const shopping = nav.getByRole("link", { name: "Shopping" });
    await expect(shopping).toBeVisible();
    await page.screenshot({ path: "tests/e2e/.artifacts/screens/nav-more-open.png", fullPage: false });

    const viewport = page.viewportSize()!;
    const navBox = (await nav.boundingBox())!;
    expect(navBox.y + navBox.height, "the bar left the bottom edge").toBeCloseTo(viewport.height, 0);
    expect(navBox.y, "the second row didn't grow the bar upwards").toBeLessThan(closedTop);
    const todo = nav.getByRole("link", { name: "To-do" });
    for (const control of [shopping, todo, page.getByRole("button", { name: "More tabs" })]) {
      const box = (await control.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    }
    // The first row's tabs are untouched: still 44px+, still all five.
    for (const label of ["Home", "Search", "Add", "Calendar", "Gallery"]) {
      expect((await nav.getByRole("link", { name: label }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
  });

  test("the handle takes no taps meant for the Add tab beneath it", async ({ page }) => {
    // Its 44px target dips 6px into the bar; Add's icon and label must sit below that.
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const handle = (await page.getByRole("button", { name: "More tabs" }).boundingBox())!;
    const icon = (await page
      .getByRole("navigation", { name: "Navigation" })
      .getByRole("link", { name: "Add" })
      .locator("svg")
      .boundingBox())!;
    expect(icon.y).toBeGreaterThanOrEqual(handle.y + handle.height);
  });

  test("a shopping list's quick-add opens inside the viewport at the 44px floor", async ({ page }) => {
    // Like the tag dropdown above, it only exists once the + is tapped.
    await page.goto("/shopping");
    await page.getByRole("button", { name: /Add to Sainsbury/ }).click();
    const field = page.getByRole("textbox", { name: /Add an item to Sainsbury/ });
    await expect(field).toBeFocused();
    await page.screenshot({ path: "tests/e2e/.artifacts/screens/shopping-quick-add.png", fullPage: true });

    for (const control of [field, page.getByRole("button", { name: "Add", exact: true })]) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
  });

  test("the calendar grid keeps one height across 4-, 5- and 6-row months", async ({ page }) => {
    await page.goto("/calendar");
    await page.getByRole("heading", { level: 1 }).waitFor();

    const gridBox = async () => {
      const box = await page.locator("[data-calendar-grid]").boundingBox();
      return box ? Math.round(box.height) : null;
    };

    const heights: (number | null)[] = [await gridBox()];
    for (let i = 0; i < 3; i++) {
      await page.getByRole("button", { name: "Next month" }).click();
      await page.waitForTimeout(150);
      heights.push(await gridBox());
    }

    expect(heights[0]).not.toBeNull();
    // A month grid that resizes as you page through the year makes everything below it
    // jump; that was the single worst thing about the old calendar.
    expect(new Set(heights).size, `grid heights across months: ${heights.join(", ")}`).toBe(1);
  });

  test("a toast renders above the tab bar, not behind it", async ({ page }) => {
    await page.goto("/settings");
    await page.getByRole("heading", { level: 1 }).waitFor();
    // Any settings action that toasts will do; sync is always available.
    const syncButton = page.getByRole("button", { name: /sync/i }).first();
    await syncButton.click();

    const toast = page.locator("[role='status']").first();
    await expect(toast).toBeVisible();

    const clear = await page.evaluate(() => {
      const t = document.querySelector("[role='status']");
      const nav = document.querySelector("nav[aria-label='Navigation']");
      if (!t || !nav) return null;
      return t.getBoundingClientRect().bottom <= nav.getBoundingClientRect().top;
    });
    expect(clear, "the toast overlaps the fixed nav").toBe(true);
  });
});
