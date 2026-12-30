import { expect, test, type Page } from "@playwright/test";
import { Schema } from "effect";
import { box, fieldIn, open, registerIn } from "./chip.ts";
import { tracesOf } from "./compile/traces.ts";

const REGISTERS = ["", "FIRST", "MIDDLE", "LAST"] as const;
const FIELDS = "field { sw = rw; } low[15:0]; field { sw = rw; } high[31:16];";
const TEXT = `property doc_group { type = string[]; component = reg; };
addrmap top {
  reg { ${FIELDS} } FIRST;
  reg { ${FIELDS} } MIDDLE;
  reg { ${FIELDS} } LAST;
  MIDDLE->doc_group = '{"BUS"};
};`;

const Place = Schema.Struct({
  node: Schema.Literals([0, 1, 2, 3]),
  field: Schema.Literals([-1, 0, 1]),
});
const Step = Schema.Struct({
  step: Schema.Literals([
    "Init",
    "Fold",
    "Open",
    "Find",
    "Previous",
    "Next",
    "Map",
    "Escape",
    "Invalid",
    "Properties",
    "Declaration",
  ]),
  target: Place,
  selected: Place,
  focus: Place,
  open: Schema.Boolean,
  draft: Schema.Boolean,
  folded: Schema.Boolean,
  panels: Schema.Array(Schema.Literals(["Properties", "Declaration"])),
  remaining: Schema.Array(Schema.Unknown),
});
type Step = typeof Step.Type;
const decode = Schema.decodeUnknownSync(Schema.NonEmptyArray(Step));

function fieldName(index: number) {
  if (index < 0) throw new Error("Expected a field target");
  return index === 0 ? "high" : "low";
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function act(page: Page, { step, target }: Step, before: Step) {
  const register = REGISTERS[target.node];
  if (step === "Fold") await button(page, "BUS, 1 register").click();
  else if (step === "Open")
    await registerIn(page, register).getByText(fieldName(target.field), { exact: true }).click();
  else if (step === "Find") {
    await page.keyboard.press("/");
    await expect(box(page, "Find")).toBeFocused();
    await box(page, "Find").fill(`${register}.${fieldName(target.field)}`);
    await page.keyboard.press("Enter");
  } else if (step === "Invalid") {
    const input = before.panels.includes("Properties")
      ? box(page, "Identifier")
      : fieldIn(page, fieldName(before.focus.field));
    await input.fill("9bad");
  } else if (step === "Next" && before.draft) await button(page, "Next register").click();
  else if (step === "Next") await page.keyboard.press("Alt+Shift+ArrowDown");
  else if (step === "Previous") await page.keyboard.press("Alt+Shift+ArrowUp");
  else if (step === "Map") await button(page, "Back to registers").click();
  else if (step === "Escape") await page.keyboard.press("Escape");
  else if (step === "Properties" || step === "Declaration") await button(page, step).click();
}

async function check(page: Page, { selected, focus, open: isOpen, folded, draft, panels }: Step) {
  const name = REGISTERS[selected.node];
  const editor = box(page, "Register name");
  if (!isOpen) {
    await expect(editor).toBeHidden();
    await expect(button(page, "BUS, 1 register")).toHaveAttribute("aria-expanded", String(!folded));
    if (focus.node) await expect(registerIn(page, REGISTERS[focus.node])).toBeFocused();
    return;
  }
  await expect(editor).toHaveValue(name);
  await expect(page.getByRole("button", { name: /^(FIRST|MIDDLE|LAST),/u })).toHaveCount(1);
  const properties = panels.includes("Properties");
  await expect(page.getByRole("group", { name: "Field properties" })).toBeVisible({
    visible: properties,
  });
  const declaration = page.getByLabel("Declaration", { exact: true });
  await expect(declaration).toBeVisible({ visible: panels.includes("Declaration") });
  if (panels.includes("Declaration")) await expect(declaration).toContainText(name);
  if (selected.field >= 0) {
    const field = fieldName(selected.field);
    const input = fieldIn(page, field);
    await expect(page.getByRole("row").filter({ has: input })).toHaveAttribute(
      "aria-current",
      "true",
    );
    const identifier = properties ? box(page, "Identifier") : input;
    await expect(identifier).toHaveValue(draft ? "9bad" : field);
    if (draft) await expect(identifier).toHaveAttribute("aria-invalid", "true");
  }
  if (!panels.length) {
    const control =
      focus.field < 0
        ? registerIn(page, REGISTERS[focus.node])
        : fieldIn(page, fieldName(focus.field));
    await expect(control).toBeFocused();
  }
}

test("View trace preserves invalid identifiers and returns to the current register across folds and Find", async ({
  page,
}) => {
  const [states] = await tracesOf("ViewReplay", { config: "View", seed: 1, count: 1, depth: 40 });
  const trace = decode(states);
  expect(trace.at(-1)?.remaining).toEqual([]);
  await open(page, TEXT);
  let before = trace[0];
  for (const state of trace) {
    await test.step(state.step, async () => {
      await act(page, state, before);
      await check(page, state);
    });
    before = state;
  }
});
