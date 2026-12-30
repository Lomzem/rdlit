import { expect, test, type Page } from "@playwright/test";
import { Schema } from "effect";
import { box, fieldIn, open, registerIn } from "./chip.ts";
import { tracesOf } from "./compile/traces.ts";

const TEXT = `addrmap top {
  reg {
    field { sw = rw; hw = r; } low[0:0] = 0;
    field { sw = rw; hw = r; } high[1:1] = 0;
  } CTRL;
};`;
const Step = Schema.Struct({
  key: Schema.String,
  field: Schema.Literals([0, 1]),
  focus: Schema.Literals(["register", "name", "draft", "reset", "select", "menu", "trigger"]),
  commands: Schema.Literals(["closed", "open", "reset"]),
  remaining: Schema.Array(Schema.String),
});
const decode = Schema.decodeUnknownSync(Schema.NonEmptyArray(Step));

function press(page: Page, key: string) {
  if (key === "Init") return page.keyboard.press("ArrowDown");
  if (key === "Search") return page.keyboard.type("reset");
  if (key !== "IME" && key !== "Prevented") return page.keyboard.press(key);
  return page.evaluate((composing) => {
    const event = new KeyboardEvent("keydown", {
      key: "r",
      code: "KeyR",
      bubbles: true,
      cancelable: true,
      isComposing: composing,
    });
    if (!composing) event.preventDefault();
    document.activeElement?.dispatchEvent(event);
  }, key === "IME");
}

test("Keyboard trace keeps the highlighted field through shortcuts, draft cancellation and Commands", async ({
  page,
}) => {
  const [states] = await tracesOf("KeyboardReplay", {
    config: "Keyboard",
    seed: 1,
    count: 1,
    depth: 40,
  });
  const trace = decode(states);
  expect(trace.at(-1)?.remaining).toEqual([]);
  await open(page, TEXT);
  const heading = registerIn(page, "CTRL");
  await heading.press("Enter");
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  await expect(heading).toBeFocused();

  for (const { key, field, focus, commands } of trace) {
    await press(page, key);
    const name = field === 0 ? "high" : "low";
    const input = fieldIn(page, name);
    await expect(page.getByRole("row").filter({ has: input })).toHaveAttribute(
      "aria-current",
      "true",
    );
    if (commands !== "closed") {
      await expect(page.getByRole("combobox", { name: "Commands" })).toBeFocused();
      if (commands === "reset") {
        const results = page.getByRole("listbox", { name: "Commands" });
        await expect(results.getByRole("option", { selected: true })).toContainText(/reset/iu);
      }
    } else if (focus === "menu") {
      await expect(page.locator('[role="menu"]:focus-within')).toBeVisible();
    } else {
      const control = {
        register: heading,
        name: input,
        draft: input,
        select: page.getByRole("combobox", { name: `${name} SW` }),
        reset: box(page, `${name} reset`),
        trigger: page.getByRole("button", { name: `${name} reset enum` }),
      };
      await expect(control[focus]).toBeFocused();
      await expect(input).toHaveValue(focus === "draft" ? "r" : name);
    }
  }
});
