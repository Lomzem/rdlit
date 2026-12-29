import { expect, test } from "bun:test";
import { addressParts, type Sheet } from "#features/compile";
import { nodesOf, sheetOf } from "../../../tests/support/sheet.ts";
import { hexOf } from "#lib/hex.ts";
import { maskOf, resetOf, resetWord } from "./numbers.ts";

/**
 * What the map says about each register, as a reader sees it. `systemrdl-compiler` 1.32.2 gave the
 * places, the accesses, the resets and the members. The words and masks follow from them by hand.
 */
function factsOf(sheet: Sheet) {
  return nodesOf(sheet)
    .filter((node) => sheet.isRegister(node))
    .map((node) => {
      const width = sheet.width(node);
      const fields = sheet.fields(node);
      const name = `${sheet.folder(node)}: ${sheet.name(node)}${sheet.dimensions(node)}`;
      const address = addressParts(sheet.address(node)).join("");
      return [
        `${name} ${address} ${width} ${resetWord(fields, width)}`,
        ...fields.map((field, index) => {
          const { bits, software, access, hardware } = field;
          const members = sheet
            .members(node, index)
            .map((member) => `${member.name}=${hexOf(member.value)}`);
          const facts = [bits, field.name, software, access, hardware, resetOf(field)];
          return [...facts, maskOf(field, width), ...members].join(" ");
        }),
      ];
    });
}

test("each register shows the facts of the reference compiler", async () => {
  const sheet = await sheetOf(`
property doc_group { component = reg | regfile | addrmap; type = string[]; };
enum state_e { IDLE = 0; RUN = 1 { name = "Running"; }; HALT = 3'h5; };
reg counts_t { field { sw = rw; } value[31:0] = 0xDEADBEEF; };
addrmap top {
  reg {
    doc_group = '{"Control", "Main"};
    field { sw = rw; hw = r; } enable[0:0] = 1;
    field { sw = r; hw = w; } busy[1:1];
    field { sw = rw; woclr; hw = w; } done[2:2] = 0;
    field { sw = rw; woset; hw = r; } start[3:3] = 0;
    field { sw = w; onwrite = wclr; hw = r; } flush[4:4] = 0;
    field { sw = r; rclr; hw = w; } events[7:5] = 3;
    field { sw = r; rset; hw = w; } armed[8:8] = 0;
    field { sw = rw; onwrite = woclr; onread = rset; hw = r; } latch[9:9] = 1;
    field { sw = w; hw = r; } key[15:12] = 0xA;
    field { sw = rw; encode = state_e; hw = rw; } state[18:16] = state_e::HALT;
    field { sw = w1; hw = r; } lock[20:20] = 0;
    field { sw = rw; rclr; hw = r; } stat[21:21] = 0;
    field { sw = rw; onwrite = wzc; hw = w; } zero[31:31] = 0;
  } CTRL @ 0x20210000;
  reg {
    regwidth = 64; accesswidth = 32;
    field { sw = rw; } low[31:0] = 0x89ABCDEF;
    field { sw = r; hw = na; } high[63:32] = 0x01234567;
  } WIDE @ 0x20210008;
  reg {
    field { sw = rw; } seed[7:0] = 0x5A;
    field { sw = rw; } copy[15:8];
    copy->reset = seed;
  } COPY @ 0x20210010;
  counts_t COUNT[4] @ 0x20210020 += 8;
};
`);
  expect(factsOf(sheet)).toEqual([
    [
      "Control / Main: CTRL 0x2021_0000 32 —",
      "31 zero w0c readWrite w 0x0 0x80000000",
      "21 stat wrc readWrite r 0x0 0x00200000",
      "20 lock w1 write r 0x0 0x00100000",
      "18:16 state rw readWrite rw state_e::HALT 0x5 0x00070000 IDLE=0x0 RUN=0x1 HALT=0x5",
      "15:12 key w write r 0xA 0x0000F000",
      "9 latch w1crs clear r 0x1 0x00000200",
      "8 armed rs read w 0x0 0x00000100",
      "7:5 events rc read w 0x3 0x000000E0",
      "4 flush woc write r 0x0 0x00000010",
      "3 start w1s readWrite r 0x0 0x00000008",
      "2 done w1c clear w 0x0 0x00000004",
      "1 busy r read w — 0x00000002",
      "0 enable rw readWrite r 0x1 0x00000001",
    ],
    [
      "top: WIDE 0x2021_0008 64 0x0123456789ABCDEF",
      "63:32 high r read na 0x1234567 0xFFFFFFFF00000000",
      "31:0 low rw readWrite rw 0x89ABCDEF 0x00000000FFFFFFFF",
    ],
    [
      "top: COPY 0x2021_0010 32 —",
      "15:8 copy rw readWrite rw seed 0x0000FF00",
      "7:0 seed rw readWrite rw 0x5A 0x000000FF",
    ],
    ["top: COUNT[4] 0x2021_0020 32 0xDEADBEEF", "31:0 value rw readWrite rw 0xDEADBEEF 0xFFFFFFFF"],
  ]);
});

test("with msb0, bit 0 is the most significant one, also if only the ranges say so", async () => {
  const sheet = await sheetOf(`
addrmap top {
  msb0;
  reg { field {} head[0:7] = 0x12; field { sw = r; } mid[8:8] = 1; field {} tail[28:31] = 0xC; } WORD;
  reg { regwidth = 16; field {} upper[0:7] = 0xAB; field {} last[15:15] = 1; } HALF;
  reg { regwidth = 64; field {} high[0:3] = 0x9; field {} low[60:63] = 0x6; } LONG @ 0x8;
  addrmap { reg { field {} inner[7:0] = 0x3; field {} top[31:31] = 1; } LSB0; } nested @ 0x20;
};
`);
  expect(factsOf(sheet)).toEqual([
    [
      "top: WORD 0x0000_0000 32 0x1280000C",
      "0:7 head rw readWrite rw 0x12 0xFF000000",
      "8 mid r read rw 0x1 0x00800000",
      "28:31 tail rw readWrite rw 0xC 0x0000000F",
    ],
    [
      "top: HALF 0x0000_0004 16 0xAB01",
      "0:7 upper rw readWrite rw 0xAB 0xFF00",
      "15 last rw readWrite rw 0x1 0x0001",
    ],
    [
      "top: LONG 0x0000_0008 64 0x9000000000000006",
      "0:3 high rw readWrite rw 0x9 0xF000000000000000",
      "60:63 low rw readWrite rw 0x6 0x000000000000000F",
    ],
    [
      "nested: LSB0 0x0000_0020 32 0x80000003",
      "31 top rw readWrite rw 0x1 0x80000000",
      "7:0 inner rw readWrite rw 0x3 0x000000FF",
    ],
  ]);
  const inferred = await sheetOf("addrmap top { reg { field {} a[31:31]; field {} b[0:7]; } R; };");
  expect(inferred.fields(0).map(({ msb, lsb }) => [msb, lsb])).toEqual([
    [31, 24],
    [0, 0],
  ]);
});

test("a register knows where systemrdl-compiler puts it, and what that tool does with its fields", async () => {
  const sheet = await sheetOf(`
reg gen_t { field { sw = rw; } value[8]; };
addrmap top {
  regfile { gen_t A; regfile { gen_t X; } inner[2] += 0x10; gen_t B; } outer[2] @ 0x100 += 0x40;
  gen_t AFTER;
  gen_t NEXT;
  gen_t FIXED @ 0x300;
  reg { field { sw = rw; hw = w; sticky; we; } alarm; field {} quiet; } INTR @ 0x304;
};
`);
  const facts = nodesOf(sheet).map((node) => {
    const [address, shift] = [sheet.address(node), sheet.addressShift(node)];
    return [sheet.name(node), hexOf(address), hexOf(address + shift), ...sheet.notes(node)];
  });
  expect(facts).toEqual([
    ["outer", "0x100", "0x100"],
    ["A", "0x100", "0x100"],
    ["inner", "0x104", "0x104"],
    ["X", "0x104", "0x104"],
    ["B", "0x118", "0x124"],
    ["AFTER", "0x15C", "0x180"],
    ["NEXT", "0x160", "0x184"],
    ["FIXED", "0x300", "0x300"],
    ["INTR", "0x304", "0x304", "rejects alarm: sticky, we"],
  ]);
});

test("each refusal of systemrdl-compiler stands at what it refuses", async () => {
  const sheet = await sheetOf(`
addrmap top {
  reg { field { sw = rw; hw = r; sticky; threshold = 3; } alarm[2]; } LIMIT @ 0x0;
  regfile { errextbus; reg { field {} f; } A[2] += 0x10; } BLOCK @ 0x10;
  reg { field {} f; } NEXT @ 0x24;
};
`);
  const notes = nodesOf(sheet).map((node) => [sheet.name(node), ...sheet.notes(node)]);
  expect(notes).toEqual([
    ["LIMIT", "rejects alarm: sticky without hw = w", "rejects alarm: threshold without counter"],
    ["BLOCK", "rejects errextbus without external"],
    ["A"],
    ["NEXT", "rejects 0x24, BLOCK ends 0x30"],
  ]);
});

test("a note from a default belongs to the first register that has the field", async () => {
  const flag = "field { sw = rw; } flag[1];";
  const sheet = await sheetOf(`
addrmap top {
  default woclr;
  reg { ${flag} } OUTSIDE;
  regfile {
    default woset;
    regfile {
      default woclr;
      reg { field { sw = rw; } other[1]; other->onwrite = wzc; } BEFORE;
      reg { ${flag} } FIRST;
      reg { ${flag} } SECOND;
    } inner;
  } outer;
};
`);
  const notes = nodesOf(sheet).map((node) => [sheet.name(node), ...sheet.notes(node)]);
  expect(notes).toEqual([
    ["OUTSIDE"],
    ["outer"],
    ["inner"],
    ["BEFORE"],
    ["FIRST", "flag woset"],
    ["SECOND"],
  ]);
});
