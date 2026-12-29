export const RESERVED = new Set(
  (
    "addrmap regfile reg field mem signal property enum struct abstract constraint external " +
    "internal alias default unsigned posedge negedge bothedge level nonsticky all component type " +
    "boolean bit longint number string ref accesstype addressingtype onreadtype onwritetype " +
    "precedencetype encode true false hw sw this inside alternate byte int real shortint " +
    "shortreal signed with within componentwidth r w na rw wr rw1 w1 rclr rset ruser woset woclr " +
    "wot wzs wzc wzt wclr wset wuser compact regalign fullalign"
  ).split(" "),
);

export function identifier(name: string) {
  return RESERVED.has(name) ? `\\${name}` : name;
}
